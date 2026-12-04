/*
 * The machinery the structured visual editors share (infrule.ts for
 * \infrule, grammar.ts for \grammar): a drawing double-clicked (on a touch
 * screen, double-tapped) opens as a panel of cells in its place; every edit is
 * a splice of the call's body, parsed again at once, so a change that would
 * leave the body unreadable is refused and what was not touched keeps its
 * bytes; Tab walks the cells in reading order; Enter in a cell opens an
 * insertion compass around it; Backspace in an empty cell arms the removal of
 * what the cell stands for and a second press removes it; Save (Ctrl+Enter or
 * Shift+Enter) writes the call back through /__dev/source-edit. Escape steps
 * out one level at a time: it closes a compass or menu, or disarms; in a cell
 * just inserted and still empty, it undoes the insertion; in any other cell,
 * it leaves the cell for the panel (Tab goes back in); in the panel, it puts
 * the drawing back, asking first whether to keep changes (✓ saves, ✗ or
 * another Escape discards). One editor is open at a time, whichever kind.
 *
 * Each editor registers what it edits (`registerCellEditor`): how to find the
 * body in a call, how to parse it, and how to draw it as cells.
 */

import { MathfieldElement } from "mathlive";
import { labelToTex, texToLabel } from "../../build/prose/mathpar";
import { applySplices, type Splice } from "../../build/prose/splice";
import type { SourceSpan } from "../../build/source-span";
import { glyph, type GlyphName } from "../icons";
import { attachPixelSnap, type PixelSnap } from "../pixel-snap";
import { addStyles, confirmWrite, errorBox, readSource, registerBusy, registerOpener, spanOf, whileOpening, writeSource } from "./core";
import { centreInk } from "./ink-centre";
import { loadMacros, systemKeyboard, wordKeys } from "./math";
import { addRuleFieldStyles, styleRuleField } from "./rule-field";
import { lastPointerWasTouch, onDoubleTap } from "./taps";

export type Parsed<Doc> = { readonly ok: true; readonly value: Doc } | { readonly ok: false; readonly reason: string };

/** A call split around its body: `\infrule{` + body + `}`. */
export interface CallParts {
  readonly open: string;
  readonly body: string;
  readonly close: string;
  /** A raw body (`\infrule!{…}`): forester groups nothing in it, so a lone ( or [ is fine. */
  readonly raw: boolean;
}

export interface CellSession<Doc> {
  readonly host: HTMLElement;
  readonly span: SourceSpan;
  /** The call as it is in the file. */
  readonly original: string;
  /** What comes before and after the body. */
  readonly open: string;
  readonly close: string;
  /** The body as edited so far, and its parse. */
  body: string;
  doc: Doc;
  readonly panel: HTMLElement;
  readonly parse: (body: string) => Parsed<Doc>;
  /** Draws the cells and the toolbar into the emptied panel. */
  readonly render: (s: CellSession<Doc>) => void;
  saving: boolean;
  /** The cell to focus once the panel is drawn again (a cell just inserted), by its `data-path`. */
  focusAfter: string | null;
  /** What a first Backspace in an empty cell armed for removal (it shows a red overlay). */
  armed: HTMLElement | null;
  /** The open compass or menu. */
  compass: HTMLElement | null;
  /** The cell a Tab walk is moving to (focused on the next frame). */
  walking: HTMLElement | null;
  /** The cell that last had focus, where a Tab walks from. */
  lastCell: HTMLElement | null;
  /** Keeps thin rules (a rule's bar, a caption's hairline) on whole device pixels. */
  snap: PixelSnap | null;
  /** The last insertion that put the caret in a new cell: the body before it, and that cell's path (Escape in it, still empty, undoes it). */
  created: { readonly body: string; readonly key: string } | null;
  /** The "Keep these changes?" prompt, while it is open. */
  prompt: HTMLElement | null;
}

/** What one kind of editor edits. */
export interface CellEditor<Doc> {
  /** The body of `call` when the call is this editor's (`\infrule{…}`), else null: not its drawing. */
  readonly split: (call: string) => CallParts | null;
  /** Parse a body; `raw` says whether forester reads it verbatim (so its groups need not balance). */
  readonly parse: (body: string, raw: boolean) => Parsed<Doc>;
  readonly render: (s: CellSession<Doc>) => void;
  /** The panel's classes beside `dev-rules`. */
  readonly panelClass?: string;
  /** Thin rules to keep on whole device pixels (pixel-snap.ts). */
  readonly snap?: string;
  /** What it edits, for the refusal ("These rules"). */
  readonly what: string;
}

/** Every cell of every editor: a MathLive field with this class. */
export const CELL = "math-field.dev-rules-math";

/** The open editor's session (any kind). */
let session: object | null = null;
let macros: Readonly<Record<string, unknown>> = {};
const editors: CellEditor<unknown>[] = [];

/** The forest's macros, for a field (loaded when an editor opens). */
export const fieldMacros = (): Readonly<Record<string, unknown>> => macros;

/** The path a cell was drawn for (its `data-path`), how a redraw finds it again. */
export const pathOf = (field: HTMLElement): string | null => field.dataset["path"] ?? null;

/** Focus `field` once mounted if it is the cell a structural change asked for. */
export const focusIfAsked = <Doc>(s: CellSession<Doc>, field: HTMLElement): void => {
  const key = pathOf(field);
  if (key !== null && s.focusAfter === key) { s.focusAfter = null; field.focus(); }
};

export const button = (icon: GlyphName, label: string, onClick: () => void): HTMLButtonElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "dev-rules-button";
  b.innerHTML = glyph(icon, 16);
  b.setAttribute("aria-label", label);
  b.title = label;
  b.addEventListener("click", (e) => { e.preventDefault(); onClick(); });
  return b;
};

export const showProblem = <Doc>(s: CellSession<Doc>, message: string): void => {
  s.panel.querySelector(":scope > .dev-source-error")?.remove();
  s.panel.append(errorBox(message));
};

/** Draw the panel anew from the current parse. */
export const redraw = <Doc>(s: CellSession<Doc>): void => {
  closeCompass(s);
  s.armed = null;
  s.panel.replaceChildren();
  s.render(s);
  s.snap?.update();
};

/**
 * Apply `splices` to the body being edited. A structural change draws the
 * panel again; a cell's text does not (`again` false), so the field the
 * pointer moved on to stays: fields find their source by path, not by span.
 */
export const change = <Doc>(s: CellSession<Doc>, splices: readonly Splice[], again = true): void => {
  const next = applySplices(s.body, splices);
  const parsed = s.parse(next);
  if (!parsed.ok) { showProblem(s, `That change would leave the source unreadable: ${parsed.reason}`); return; }
  // An insertion that puts the caret in a new cell can be undone from it by Escape; any other structural change forgets it.
  if (s.focusAfter !== null) s.created = { body: s.body, key: s.focusAfter };
  else if (again) s.created = null;
  s.body = next;
  s.doc = parsed.value;
  if (again) redraw(s);
};

/** Put the body back to `body` and draw it, keys in the panel. */
const restore = <Doc>(s: CellSession<Doc>, body: string): void => {
  const parsed = s.parse(body);
  if (!parsed.ok) return;
  s.body = body;
  s.doc = parsed.value;
  s.created = null;
  s.focusAfter = null;
  redraw(s);
  s.panel.focus();
};

/** Focus the cell `step` away from `field` in reading order (every cell of the panel), once MathLive's key handling is done. */
export const walkCells = <Doc>(s: CellSession<Doc>, field: HTMLElement, step: 1 | -1): void => {
  const cells = [...s.panel.querySelectorAll<HTMLElement>(CELL)];
  // A second Tab before the first one's move landed walks on from where that one is going.
  const from = s.walking ?? field;
  const next = cells[cells.indexOf(from) + step];
  if (next === undefined) return;
  s.walking = next;
  requestAnimationFrame(() => {
    next.focus();
    // Recorded here, not left to focusin (which Firefox delivers late for a field's shadow root).
    s.lastCell = next;
    if (s.walking === next) s.walking = null;
  });
};

/** Tab and Shift+Tab while the editor is open: the next or previous cell from the pending target or the last focused one, never the page's next control. */
const tabKey = <Doc>(s: CellSession<Doc>, e: KeyboardEvent): boolean => {
  if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return false;
  const from = s.walking ?? s.lastCell;
  if (from === null) return false;
  e.preventDefault();
  e.stopImmediatePropagation();
  walkCells(s, from, e.shiftKey ? -1 : 1);
  return true;
};

/** Arrows past a cell's edge walk on to the next cell in reading order, as Tab does. */
export const walkOnMoveOut = <Doc>(s: CellSession<Doc>, field: MathfieldElement): void => {
  field.addEventListener("move-out", (e) => {
    const direction = (e as CustomEvent<{ direction: string }>).detail.direction;
    e.preventDefault();
    walkCells(s, field, direction === "backward" || direction === "upward" ? -1 : 1);
  });
};

export const disarm = <Doc>(s: CellSession<Doc>): void => {
  s.armed?.classList.remove("dev-rules-armed");
  s.armed = null;
};

/**
 * Backspace or Delete in an empty cell, as Mathcha's cells take it: the first
 * press arms the removal of what the cell stands for (a red overlay on
 * `target`), a second removes it. `remove` gives the splice, or null when
 * there is nothing the cell may take away (the last of its kind).
 */
export const armOrRemove = <Doc>(s: CellSession<Doc>, target: HTMLElement, remove: () => Splice | null): void => {
  if (s.armed === target) {
    const splice = remove();
    disarm(s);
    if (splice !== null) change(s, [splice]);
    return;
  }
  disarm(s);
  if (remove() === null) return;
  s.armed = target;
  target.classList.add("dev-rules-armed");
};

/** Whether `e` is a plain Enter (no modifier), the key that opens the compass. */
export const plainEnter = (e: KeyboardEvent): boolean => e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;

/** A key in an empty cell that erases it. */
export const erasesEmpty = (field: MathfieldElement, e: KeyboardEvent): boolean =>
  (e.key === "Backspace" || e.key === "Delete") && field.value.trim() === "";

// ---- the insertion compass (Mathcha's Enter in an array cell)

export type Direction = "up" | "down" | "left" | "right";
const ARROWS: ReadonlyMap<string, Direction> = new Map([["ArrowUp", "up"], ["ArrowDown", "down"], ["ArrowLeft", "left"], ["ArrowRight", "right"]]);
/** A chip around a cell; a `far` one sits beyond the near one in its direction, reached by pressing that arrow again. */
export interface Chip { readonly direction: Direction; readonly far?: boolean; readonly label: string; readonly run: () => void }

/** Closes whatever compass or menu is open, and drops its key listener. */
let stopCompassKeys: (() => void) | null = null;

export const closeCompass = <Doc>(s: CellSession<Doc>): void => {
  stopCompassKeys?.();
  stopCompassKeys = null;
  s.compass?.remove();
  s.compass = null;
};

/**
 * Chips around `cell`: arrows choose by direction, Enter takes the chosen
 * one, Escape or any other key closes. The caret stays in the cell (MathLive
 * takes focus back from anything else during its key event); while the
 * compass is open, every key is the compass's, caught before the cell sees it.
 * `first` is the direction chosen at the start.
 */
export const openCompass = <Doc>(s: CellSession<Doc>, cell: HTMLElement, chips: readonly Chip[], first: Direction = "right"): void => {
  closeCompass(s);
  if (chips.length === 0) return;
  const box = document.createElement("div");
  box.className = "dev-rules-compass";
  box.setAttribute("role", "menu");
  box.setAttribute("aria-label", "Insert");
  const rect = cell.getBoundingClientRect();
  let chosen = chips.find((c) => c.direction === first && c.far !== true) ?? chips[0]!;
  const elements = new Map<Chip, HTMLElement>();
  for (const chip of chips) {
    const el = document.createElement("button");
    el.type = "button";
    el.tabIndex = -1;
    el.className = `dev-rules-chip dev-rules-chip--${chip.direction}${chip.far === true ? " dev-rules-chip--far" : ""}`;
    el.textContent = chip.label;
    el.setAttribute("role", "menuitem");
    // A click on a chip must not take the caret from the cell first.
    el.addEventListener("mousedown", (e) => { e.preventDefault(); });
    el.addEventListener("click", () => { closeCompass(s); chip.run(); });
    elements.set(chip, el);
    box.append(el);
  }
  const mark = (): void => {
    for (const [chip, el] of elements) {
      el.classList.toggle("dev-rules-chip--chosen", chip === chosen);
      el.setAttribute("aria-checked", String(chip === chosen));
    }
  };
  mark();
  box.style.insetBlockStart = `${rect.top + window.scrollY}px`;
  box.style.insetInlineStart = `${rect.left + window.scrollX}px`;
  box.style.inlineSize = `${rect.width}px`;
  box.style.blockSize = `${rect.height}px`;
  const onKey = (e: KeyboardEvent): void => {
    if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const direction = ARROWS.get(e.key);
    if (direction !== undefined) {
      // The near chip first; the same arrow again goes on to the far one.
      const near = chips.find((c) => c.direction === direction && c.far !== true);
      const far = chips.find((c) => c.direction === direction && c.far === true);
      chosen = (chosen === near && far !== undefined ? far : near ?? far) ?? chosen;
      mark();
      return;
    }
    closeCompass(s);
    if (e.key === "Enter") chosen.run();
  };
  const onAway = (e: Event): void => { if (!(e.target instanceof Node && box.contains(e.target))) closeCompass(s); };
  window.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onAway, true);
  stopCompassKeys = () => {
    window.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onAway, true);
  };
  document.body.append(box);
  s.compass = box;
};

// ---- the less common actions: a menu on right-click

export interface MenuItem {
  readonly label: string;
  readonly run: (() => void) | null;
  /** A heading drawn above this item when it starts a new section. */
  readonly section?: string;
  /** A choice that is on (a check) or off (the check's column kept empty); absent for a plain action. */
  readonly checked?: boolean;
}

/**
 * Keep a menu opened at (x, y) inside the visible viewport: below y when it fits, else
 * above `above` (the top of what opened it) when that side has more room, and
 * scrolling within the larger side when neither fits; shifted left from x as far
 * as its width needs.
 */
export const placeInView = (menu: HTMLElement, x: number, y: number, above: number): void => {
  const margin = 8;
  // A menu shown again (filtered as the user types) is measured at its full height;
  // the cap set below is its whole box, padding and border included.
  menu.style.maxBlockSize = "";
  menu.style.boxSizing = "border-box";
  const { width, height } = menu.getBoundingClientRect();
  // The part of the page on screen: on a phone the keyboard covers the bottom of the
  // layout viewport, and only the visual viewport says so.
  const view = window.visualViewport;
  const viewTop = view?.offsetTop ?? 0;
  const viewBottom = view === null ? window.innerHeight : view.offsetTop + view.height;
  const below = viewBottom - margin - y;
  const over = above - margin - viewTop;
  let top = y;
  if (height > below && over > below) {
    top = Math.max(viewTop + margin, above - height);
    if (height > over) menu.style.maxBlockSize = `${over}px`;
  } else if (height > below) {
    menu.style.maxBlockSize = `${below}px`;
  }
  menu.style.overflowY = "auto";
  const left = Math.max(margin, Math.min(x, window.innerWidth - margin - width));
  menu.style.insetBlockStart = `${top + window.scrollY}px`;
  menu.style.insetInlineStart = `${left + window.scrollX}px`;
};

export const openMenu = <Doc>(s: CellSession<Doc>, x: number, y: number, items: readonly MenuItem[], opts: { readonly above?: number } = {}): void => {
  closeCompass(s);
  const menu = document.createElement("div");
  // Set below, once the listeners it removes exist.
  let done = (): void => { menu.remove(); };
  menu.className = "dev-rules-menu";
  menu.setAttribute("role", "menu");
  // Every row keeps the check column when any row is a choice, so the labels share one edge.
  const checks = items.some((i) => i.checked !== undefined);
  let section: string | undefined;
  for (const item of items) {
    if (item.section !== undefined && item.section !== section) {
      section = item.section;
      const head = document.createElement("div");
      head.className = "dev-rules-menu-section";
      head.setAttribute("role", "presentation");
      head.textContent = item.section;
      menu.append(head);
    }
    const el = document.createElement("button");
    el.type = "button";
    el.setAttribute("role", item.checked === undefined ? "menuitem" : "menuitemcheckbox");
    if (item.checked !== undefined) el.setAttribute("aria-checked", String(item.checked));
    if (checks) {
      const mark = document.createElement("span");
      mark.className = "dev-rules-menu-check";
      if (item.checked === true) mark.innerHTML = glyph("check", 14);
      el.append(mark);
    }
    el.append(item.label);
    el.disabled = item.run === null;
    el.addEventListener("click", () => { done(); item.run?.(); });
    menu.append(el);
  }
  menu.style.insetBlockStart = `${y + window.scrollY}px`;
  menu.style.insetInlineStart = `${x + window.scrollX}px`;
  const above = opts.above ?? y;
  done = (): void => {
    menu.remove();
    if (s.compass === menu) s.compass = null;
    document.removeEventListener("pointerdown", away, true);
    document.removeEventListener("keydown", away, true);
  };
  const away = (e: Event): void => {
    if (e instanceof KeyboardEvent && e.key !== "Escape") return;
    if (e.target instanceof Node && menu.contains(e.target)) return;
    done();
  };
  document.addEventListener("pointerdown", away, true);
  document.addEventListener("keydown", away, true);
  document.body.append(menu);
  placeInView(menu, x, y, above);
  s.compass = menu;
  menu.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
};

/** Open the context menu `items` on right-click in `box` (not in a box of the same kind nested in it). */
/**
 * Open the context menu `items` on right-click anywhere in `box`, its cells
 * included: caught on the way down (capture), before a cell's MathLive takes
 * it for its own menu. Only the innermost box with a menu answers (an
 * alternative's row sits inside its production's block); `kind` is kept for
 * the callers' readability, the boxes are found by their data-menu mark.
 */
export const menuOn = <Doc>(s: CellSession<Doc>, box: HTMLElement, kind: string, items: () => readonly MenuItem[]): void => {
  box.dataset["menu"] = kind;
  box.addEventListener("contextmenu", (e) => {
    if (!(e.target instanceof Element) || e.target.closest("[data-menu]") !== box) return;
    e.preventDefault();
    e.stopPropagation();
    openMenu(s, e.clientX, e.clientY, items());
  }, { capture: true });
};

// ---- text cells: a label, a caption, a grammar's annotation

const faceSheets = new Map<string, CSSStyleSheet>();

/**
 * A text-mode field holding `text` (label source: plain text, math in $…$),
 * set in `face` (CSS for its shadow root: the font the drawing uses there);
 * `commit` gets the new source when it changes. `onKey` sees each key
 * first and returns whether it took it; otherwise Enter keeps the text and
 * moves on (a label has nothing to insert).
 *
 * With `texCommands` (a rule's label, a figure's caption: TASK-18.6) a
 * backslash typed in the text starts a TeX command as in a formula, with
 * MathLive's own suggestion list: the field goes to math mode just before
 * the key reaches MathLive, which then takes `\` as the start of a command.
 * While the command is typed, Enter, Tab and Escape are MathLive's (they
 * choose or cancel it); once it is chosen the field goes back to text, so the
 * words after it are set as the face sets text (small capitals in a label).
 * Without it, a backslash is a character (a grammar's annotation).
 */
export const textCell = (
  text: string, className: string, label: string, face: string, commit: (next: string) => void,
  onKey?: (field: MathfieldElement, e: KeyboardEvent) => boolean,
  options: { readonly texCommands?: boolean } = {},
): MathfieldElement => {
  const field = new MathfieldElement({ defaultMode: "text" });
  field.className = `dev-rules-math ${className}`;
  field.setAttribute("aria-label", label);
  if (text === "") field.classList.add("dev-rules-math--empty");
  const initial = text === "" ? "" : labelToTex(text);
  queueMicrotask(() => {
    field.macros = { ...field.macros, ...macros } as typeof field.macros;
    field.value = initial;
    styleRuleField(field);
    wordKeys(field);
    systemKeyboard(field);
    const root = field.shadowRoot;
    if (root !== null) {
      let sheet = faceSheets.get(face);
      if (sheet === undefined) { sheet = new CSSStyleSheet(); sheet.replaceSync(face); faceSheets.set(face, sheet); }
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    }
  });
  let start = initial;
  field.addEventListener("focusin", () => { start = field.value; });
  field.addEventListener("input", () => { field.classList.toggle("dev-rules-math--empty", field.value.trim() === ""); });
  field.addEventListener("change", () => {
    const value = field.value;
    if (value === start) return;
    start = value;
    // A text-mode field writes plain text as is (math as $…$), but keeps \text{…} runs it was given.
    const source = (value.includes(String.raw`\text{`) ? texToLabel(value) : value).trim();
    // MathLive pads the math it serialises (`$ \top $  more`): written as typed, `$\top$ more`.
    commit(options.texCommands === true ? source.replaceAll(/\$\s*([^$]*?)\s*\$/g, "$$$1$$").replaceAll(/ {2,}/g, " ") : source);
  });
  /** Math mode was entered for a command typed after a backslash: back to text once that command is done. */
  let commandFromText = false;
  field.addEventListener("keydown", (e) => {
    // A command being typed: its keys are MathLive's, which offers and chooses the completions.
    if (field.mode === "latex") return;
    // After the command, a letter or a space is the label's text again; ^, _, digits and the like stay in the
    // math (\alpha_1). Decided at the next key rather than on MathLive's events, which around a chosen
    // command leave and re-enter math mode in an order of their own.
    if (commandFromText && field.mode === "math" && !e.ctrlKey && !e.metaKey && !e.altKey && /^[\p{L} ]$/u.test(e.key)) {
      commandFromText = false;
      field.executeCommand(["switchMode", "text"]);
    }
    if (options.texCommands === true && e.key === "\\" && !e.ctrlKey && !e.metaKey && !e.altKey && field.mode === "text") {
      field.executeCommand(["switchMode", "math"]);
      commandFromText = true;
      return;
    }
    if (onKey?.(field, e) === true) return;
    if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); field.blur(); }
  }, { capture: true });
  return field;
};

// ---- opening, saving, closing

export const closeEditor = <Doc>(s: CellSession<Doc>): void => {
  closeCompass(s);
  s.snap?.detach();
  s.panel.remove();
  s.host.hidden = false;
  if (session === s) session = null;
};

export const saveEditor = async <Doc>(s: CellSession<Doc>): Promise<void> => {
  if (s.saving) return;
  closePrompt(s);
  // A field being typed in has not sent its change yet.
  (document.activeElement as HTMLElement | null)?.blur();
  const call = s.open + s.body + s.close;
  if (call === s.original) { closeEditor(s); return; }
  s.saving = true;
  s.panel.setAttribute("aria-busy", "true");
  const result = await writeSource(s.host, s.span, s.original, call);
  s.saving = false;
  s.panel.removeAttribute("aria-busy");
  if (!result.ok) { showProblem(s, result.message); return; }
  closeEditor(s);
  confirmWrite(s.host);
};

const dirty = <Doc>(s: CellSession<Doc>): boolean => s.open + s.body + s.close !== s.original;

const closePrompt = <Doc>(s: CellSession<Doc>): void => {
  s.prompt?.remove();
  s.prompt = null;
};

/** "Keep these changes?": ✓ saves, ✗ discards; arrows or Tab move between them, Enter takes one, Escape discards. */
const askKeep = <Doc>(s: CellSession<Doc>): void => {
  closePrompt(s);
  const box = document.createElement("div");
  box.className = "dev-rules-prompt";
  box.setAttribute("role", "alertdialog");
  box.setAttribute("aria-label", "Keep these changes?");
  const text = document.createElement("span");
  text.textContent = "Keep these changes?";
  const keep = button("check", "Keep: save the changes (Enter)", () => { closePrompt(s); void saveEditor(s); });
  const discard = button("x", "Discard the changes (Escape)", () => { closePrompt(s); closeEditor(s); });
  keep.classList.add("dev-rules-prompt-keep");
  box.append(text, keep, discard);
  s.panel.append(box);
  s.prompt = box;
  keep.focus();
};

/** Keys while the prompt is open; true when taken. */
const promptKey = <Doc>(s: CellSession<Doc>, e: KeyboardEvent): boolean => {
  const box = s.prompt;
  if (box === null) return false;
  const buttons = [...box.querySelectorAll<HTMLButtonElement>("button")];
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "Escape") { e.preventDefault(); closePrompt(s); closeEditor(s); return true; }
  if (["ArrowLeft", "ArrowRight", "Tab"].includes(e.key)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const step = e.key === "ArrowLeft" || (e.key === "Tab" && e.shiftKey) ? -1 : 1;
    buttons[(Math.max(at, 0) + step + buttons.length) % buttons.length]?.focus();
    return true;
  }
  // Enter clicks the focused button itself.
  return false;
};

/** Escape, one level at a time (the header says which); true when taken. */
const escapeKey = <Doc>(s: CellSession<Doc>, e: KeyboardEvent): boolean => {
  if (e.key !== "Escape") return false;
  // The compass, a menu or an armed delete take Escape first.
  if (s.compass !== null) return true;
  // Stopped here: MathLive's own Escape would switch the cell to LaTeX entry.
  if (s.armed !== null) { e.preventDefault(); e.stopImmediatePropagation(); disarm(s); return true; }
  const active = document.activeElement;
  const cell = active instanceof HTMLElement && s.panel.contains(active) && active.matches(CELL) ? active as MathfieldElement : null;
  // MathLive's own LaTeX entry (a backslash typed in a math cell) takes its Escape.
  if (cell?.mode === "latex") return false;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (cell !== null) {
    const created = s.created;
    if (created !== null && pathOf(cell) === created.key && cell.value.trim() === "") { restore(s, created.body); return true; }
    cell.blur();
    s.panel.focus();
    return true;
  }
  if (dirty(s)) askKeep(s);
  else closeEditor(s);
  return true;
};

/**
 * A toolbar whose groups do not fit on one row folds them into one button:
 * a menu with a section per group (its aria-label) and an item per button,
 * which clicks that button, so each action keeps one implementation. Whether
 * it fits is measured, not set at a breakpoint: the row is laid out whole and
 * folds when it overflows, at any width and button size (2026-11-27: wrapped,
 * the groups fell into ragged rows on a phone).
 */
let folded: HTMLElement | null = null;
const fitObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
  for (const e of entries) {
    const bar = e.target as HTMLElement;
    delete bar.dataset["compact"];
    // What the whole row needs: its shown children and the gaps between them. (Not scrollWidth: the row
    // is end-aligned, so what does not fit spills off its start edge, which scrollWidth does not count.)
    const shown = [...bar.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.offsetParent !== null);
    const gap = Number.parseFloat(getComputedStyle(bar).columnGap) || 0;
    const needed = shown.reduce((sum, c) => sum + c.getBoundingClientRect().width, 0) + gap * Math.max(0, shown.length - 1);
    if (needed > bar.clientWidth + 0.5) bar.dataset["compact"] = "";
  }
});

export const foldToolbar = <Doc>(s: CellSession<Doc>, bar: HTMLElement): void => {
  const groups = [...bar.querySelectorAll<HTMLElement>(":scope > [role=group]")];
  if (groups.length === 0) return;
  const more = button("sliders-horizontal", "Figure options", () => {
    const items = groups.flatMap((g) => [...g.querySelectorAll<HTMLButtonElement>("button")].map((b): MenuItem => {
      const pressed = b.getAttribute("aria-pressed");
      return {
        section: g.getAttribute("aria-label") ?? "",
        label: b.getAttribute("aria-label") ?? "",
        run: b.disabled ? null : () => { b.click(); },
        ...(pressed === null ? {} : { checked: pressed === "true" }),
      };
    }));
    const r = more.getBoundingClientRect();
    openMenu(s, r.left, r.bottom + 4, items, { above: r.top - 4 });
  });
  more.classList.add("dev-rules-more");
  more.setAttribute("aria-haspopup", "menu");
  bar.prepend(more);
  if (folded !== null) fitObserver?.unobserve(folded);
  folded = bar;
  fitObserver?.observe(bar);
};

/** The toolbar's Cancel and Save. */
export const closeButtons = <Doc>(s: CellSession<Doc>): HTMLButtonElement[] => [
  button("x", "Cancel (Escape)", () => { closeEditor(s); }),
  button("check", "Save (Ctrl+Enter)", () => { void saveEditor(s); }),
];

const refuse = (host: HTMLElement, message: string): void => {
  host.querySelector(":scope > .dev-source-error")?.remove();
  const box = errorBox(message);
  box.addEventListener("click", () => box.remove());
  host.append(box);
};

const openWith = async <Doc>(editor: CellEditor<Doc>, host: HTMLElement, span: SourceSpan, call: string, parts: CallParts): Promise<void> => {
  const parse = (body: string): Parsed<Doc> => editor.parse(body, parts.raw);
  const parsed = parse(parts.body);
  if (!parsed.ok) { refuse(host, `${editor.what} cannot be edited visually (${parsed.reason}): edit them in the source.`); return; }
  macros = await loadMacros();
  // Replaced while loading (a swap that was already fetching): nothing to open on.
  if (!host.isConnected || session !== null) return;
  const panel = document.createElement("div");
  panel.className = `dev-rules${editor.panelClass === undefined ? "" : ` ${editor.panelClass}`}`;
  // Focusable, so Escape out of a cell leaves the keys with the editor.
  panel.tabIndex = -1;
  const s: CellSession<Doc> = {
    host, span, original: call, open: parts.open, close: parts.close, body: parts.body, doc: parsed.value, panel,
    parse, render: editor.render,
    saving: false, focusAfter: null, armed: null, compass: null, snap: null, walking: null, lastCell: null,
    created: null, prompt: null,
  };
  session = s;
  host.hidden = true;
  host.after(panel);
  if (editor.snap !== undefined) {
    // Every thin rule one device pixel thick and starting on a device pixel, so equal rules paint equal.
    s.snap = attachPixelSnap({ root: panel, selector: editor.snap, axis: "both", block: 1, observe: [panel] });
    // Typing moves them without resizing the panel: snap again after each edit.
    panel.addEventListener("input", () => { s.snap?.update(); });
  }
  redraw(s);
  panel.addEventListener("focusin", (e) => {
    if (e.target instanceof HTMLElement && e.target.matches(CELL)) s.lastCell = e.target;
  });
  // On the document while open: a redraw can take the focused control away.
  const onKey = (e: KeyboardEvent): void => {
    if (session !== s) { document.removeEventListener("keydown", onKey, true); return; }
    if (promptKey(s, e)) return;
    // Tab and Shift+Tab walk the cells, handled here, before any field, so a
    // Tab that lands while focus is still moving does not reach the browser's
    // own focus order.
    if (s.compass === null && s.prompt === null && tabKey(s, e)) return;
    if (escapeKey(s, e)) return;
    // Save: Ctrl+Enter, or Shift+Enter (a cell has no use for it).
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey || (e.shiftKey && !e.altKey)) && s.prompt === null) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void saveEditor(s);
    }
  };
  document.addEventListener("keydown", onKey, true);
};

const open = (host: HTMLElement): Promise<void> => whileOpening(async () => {
  const span = spanOf(host);
  if (span === null || session !== null) return;
  const call = await readSource(span);
  if (call === null) return;
  for (const editor of editors) {
    const parts = editor.split(call);
    // Another drawing (\texmath, \align, …) is not this editor's.
    if (parts !== null) { await openWith(editor, host, span, call, parts); return; }
  }
});

const drawingAt = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>("span.tex-block[data-src]") : null;

let installed = false;

/** Make drawings of `editor`'s kind open in it on double-click or double-tap. */
export const registerCellEditor = <Doc>(editor: CellEditor<Doc>): void => {
  editors.push(editor as unknown as CellEditor<unknown>);
  if (installed) return;
  installed = true;
  addRuleFieldStyles();
  addStyles(CELL_EDITOR_CSS);
  document.addEventListener("dblclick", (event) => {
    if (lastPointerWasTouch()) return;
    const host = drawingAt(event.target);
    if (host === null) return;
    event.preventDefault();
    void open(host);
  });
  onDoubleTap((target) => {
    const host = drawingAt(target);
    if (host === null) return false;
    void open(host);
    return true;
  });
  registerBusy(() => session !== null);
  // A drawing is these editors' when one of them can split its call.
  registerOpener(async (el) => {
    const host = drawingAt(el);
    const span = host === null ? null : spanOf(host);
    const call = span === null ? null : await readSource(span);
    if (host === null || call === null || !editors.some((e) => e.split(call) !== null)) return false;
    await open(host);
    return true;
  }, (el) => drawingAt(el) !== null);
  // Each symbol in MathLive's suggestion list, centred on its ink once drawn.
  let pending = 0;
  new MutationObserver(() => {
    if (pending !== 0) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      for (const box of document.querySelectorAll<HTMLElement>("#mathlive-suggestion-popover .ML__popover__command")) centreInk(box);
    });
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
};

/** The panel, its toolbar, the armed overlay, the compass, the menu and MathLive's suggestion list: the same in every editor. */
const CELL_EDITOR_CSS = String.raw`
.dev-rules {
  display: flex; flex-direction: column; gap: 8px; margin-block: 1rem; padding: 8px 12px;
  border-radius: var(--radius-md, 6px);
  /* The page's own surface: the cells sit where the drawing was, marked only by a hairline. */
  outline: 1px solid color-mix(in srgb, var(--link-color, #174d8b) 35%, transparent);
}
.dev-rules[aria-busy="true"] { opacity: 0.6; }
/* Touch targets on a touch screen. */
@media (pointer: coarse) { .dev-rules { --dev-rules-button: 44px; } }
/* One row; buttons never shrink. When the groups do not fit it folds them into the options menu (foldToolbar). */
.dev-rules-actions { display: flex; justify-content: flex-end; gap: 4px; min-inline-size: 0; }
.dev-rules-actions > .dev-rules-more { display: none; margin-inline-end: auto; }
.dev-rules-actions[data-compact] > [role=group] { display: none; }
.dev-rules-actions[data-compact] > .dev-rules-more { display: grid; }
.dev-rules-align { display: flex; gap: 2px; margin-inline-end: auto; }
.dev-rules-group { display: flex; gap: 2px; margin-inline-end: 8px; }
.dev-rules-button {
  display: grid; place-items: center; flex: none; inline-size: var(--dev-rules-button, 28px); block-size: var(--dev-rules-button, 28px); padding: 0;
  border: 0; border-radius: var(--radius-sm, 3px); cursor: pointer;
  color: var(--muted-color, #6b6b76);
  background: color-mix(in srgb, var(--text-color, #1b1b21) 8%, var(--bg-color, #fff));
}
.dev-rules-button:hover:not(:disabled), .dev-rules-button:focus-visible { color: var(--text-color, #1b1b21); background: color-mix(in srgb, var(--text-color, #1b1b21) 16%, var(--bg-color, #fff)); }
.dev-rules-button[aria-pressed="true"] { color: var(--link-color, #174d8b); background: color-mix(in srgb, var(--link-color, #174d8b) 18%, var(--bg-color, #fff)); }
.dev-rules-button:disabled { opacity: 0.4; cursor: not-allowed; }
.dev-rules:focus { outline-color: color-mix(in srgb, var(--link-color, #174d8b) 60%, transparent); }
/* "Keep these changes?": a row at the panel's foot, the question and two buttons. */
.dev-rules-prompt { display: flex; align-items: center; justify-content: flex-end; gap: 6px; font: 500 0.8125rem/1.4 var(--body-font-stack, system-ui, sans-serif); color: var(--text-color, #1b1b21); }
.dev-rules-prompt > span { margin-inline-end: 4px; }
.dev-rules-prompt .dev-rules-button:focus-visible, .dev-rules-prompt .dev-rules-button:focus { outline: 2px solid var(--link-color, #174d8b); outline-offset: 1px; }
.dev-rules-prompt-keep { color: var(--link-color, #174d8b); }
/* What one more Backspace removes. */
.dev-rules-armed { position: relative; }
.dev-rules-armed::after {
  content: ""; position: absolute; inset: -2px; pointer-events: none; border-radius: var(--radius-sm, 3px);
  background: color-mix(in srgb, #e5484d 25%, transparent); outline: 1px solid #e5484d;
}
math-field.dev-rules-armed { background: color-mix(in srgb, #e5484d 25%, transparent); outline: 1px solid #e5484d; }
/* Enter in a cell: flat chips around it in the page's text face; the chosen one is a tint, no border. */
.dev-rules-compass { position: absolute; z-index: var(--z-controls, 20); outline: none; pointer-events: none; }
.dev-rules-chip {
  position: absolute; pointer-events: auto; white-space: nowrap; padding: 4px 8px;
  font: 500 0.8125rem/1 var(--body-font-stack, system-ui, sans-serif); color: var(--text-color, #1b1b21);
  background: color-mix(in srgb, var(--text-color, #1b1b21) 10%, var(--bg-color, #fff));
  border: 0; border-radius: var(--radius-sm, 3px); cursor: pointer;
}
@supports (text-box: trim-both cap alphabetic) {
  .dev-rules-chip { text-box: trim-both cap alphabetic; padding-block: 6px; }
}
.dev-rules-chip--chosen { color: var(--text-color, #1b1b21); background: color-mix(in srgb, var(--link-color, #174d8b) 30%, var(--bg-color, #fff)); }
.dev-rules-chip--up { inset-block-end: calc(100% + 4px); inset-inline-start: 50%; translate: -50% 0; }
.dev-rules-chip--down { inset-block-start: calc(100% + 4px); inset-inline-start: 50%; translate: -50% 0; }
.dev-rules-chip--left { inset-inline-end: calc(100% + 4px); inset-block-start: 50%; translate: 0 -50%; }
.dev-rules-chip--right { inset-inline-start: calc(100% + 4px); inset-block-start: 50%; translate: 0 -50%; }
/* The far chip in a direction: one chip further out. */
.dev-rules-chip--up.dev-rules-chip--far { inset-block-end: calc(100% + 4px + 1.75rem); }
.dev-rules-chip--down.dev-rules-chip--far { inset-block-start: calc(100% + 4px + 1.75rem); }
.dev-rules-menu {
  position: absolute; z-index: var(--z-controls, 20); display: flex; flex-direction: column; padding: 4px;
  background: var(--bg-color, #fff); border: 1px solid color-mix(in srgb, var(--text-color, #1b1b21) 20%, transparent);
  border-radius: var(--radius-md, 6px); box-shadow: 0 6px 20px color-mix(in srgb, #000 18%, transparent);
}
.dev-rules-menu button {
  padding: 4px 10px; text-align: start; font: 0.8125rem/1.5 var(--body-font-stack, system-ui, sans-serif); color: var(--text-color, #1b1b21);
  background: transparent; border: 0; border-radius: var(--radius-sm, 3px); cursor: pointer;
}
.dev-rules-menu button:hover:not(:disabled), .dev-rules-menu button:focus-visible { background: color-mix(in srgb, var(--text-color, #1b1b21) 8%, transparent); outline: none; }
.dev-rules-menu button:disabled { opacity: 0.45; cursor: not-allowed; }
.dev-rules-menu button { display: flex; align-items: center; gap: 6px; }
.dev-rules-menu-check { display: grid; place-items: center; flex: none; inline-size: 14px; block-size: 14px; color: var(--link-color, #174d8b); }
.dev-rules-menu-section { padding: 6px 10px 2px; font: 600 0.6875rem/1.4 var(--body-font-stack, system-ui, sans-serif); letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted-color, #6b6b76); }
.dev-rules-menu-section:not(:first-child) { margin-block-start: 4px; border-block-start: 1px solid color-mix(in srgb, var(--text-color, #1b1b21) 12%, transparent); }
@media (pointer: coarse) { .dev-rules-menu button { min-block-size: 44px; } }
/* MathLive's command suggestions, as VS Code's IntelliSense list: a dense list, the command left in mono, the symbol right, the current row a flat tint. (MathLive's own sheet sets the large dark popover with arrow tips.) */
body #mathlive-suggestion-popover {
  min-inline-size: 14rem; padding: 2px; text-align: start; border-radius: 4px;
  color: var(--text-color, #1b1b21); background: var(--bg-color, #fff);
  border: 1px solid color-mix(in srgb, var(--text-color, #1b1b21) 18%, transparent);
  box-shadow: 0 4px 14px color-mix(in srgb, #000 22%, transparent);
}
body #mathlive-suggestion-popover.top-tip::after, body #mathlive-suggestion-popover.bottom-tip::after { display: none; }
body #mathlive-suggestion-popover ul { max-block-size: 15rem; align-items: stretch; }
body #mathlive-suggestion-popover li {
  margin: 0; padding: 0 4px 0 8px; inline-size: auto; block-size: 32px; align-items: center; column-gap: 16px;
  border-radius: 3px; font: 0.8125rem/1 var(--body-font-stack, system-ui, sans-serif);
}
body #mathlive-suggestion-popover li:hover { background: color-mix(in srgb, var(--text-color, #1b1b21) 6%, transparent); }
body #mathlive-suggestion-popover li.ML__popover__current { color: var(--text-color, #1b1b21); background: color-mix(in srgb, var(--link-color, #174d8b) 24%, transparent); }
body #mathlive-suggestion-popover .ML__popover__latex { order: 0; font: 0.75rem/1 var(--font-mono, ui-monospace, monospace); }
/* The rendered symbol in a square box of its own, centred both ways, so no glyph sits against an edge (as Mathcha's symbol list does). */
body #mathlive-suggestion-popover .ML__popover__command {
  order: 1; display: grid; place-items: center; flex: none;
  min-inline-size: 1.75rem; block-size: 1.75rem; padding-inline: 4px; box-sizing: border-box; font-size: 1rem; line-height: 1; white-space: nowrap;
  border-radius: 3px; background: color-mix(in srgb, var(--text-color, #1b1b21) 5%, transparent);
}
/* Centred on its ink, not its em box (ink-centre.ts measures it). */
body #mathlive-suggestion-popover .ML__popover__command > * { translate: var(--ink-dx, 0) var(--ink-dy, 0); }
body #mathlive-suggestion-popover .ML__popover__keybinding { display: none; }
`;
