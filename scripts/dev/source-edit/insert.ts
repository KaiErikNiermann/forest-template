/*
 * Adding and deleting blocks from the page (TASK-1.16).
 *
 * The + beside a block's handle (blocks.ts), / on a focused handle, or Alt+N
 * (Alt+Shift+N for above) opens a palette under the block: a filter field over
 * the elements the AST editor lets go below it, above it, or inside it at the
 * end (/__dev/ast-insertions, the catalogue the typed backslash prefix also
 * offers, scripts/build/prose/insertions.ts), and a command to delete the
 * block. Typing filters by name or label, the arrows choose, Alt+Up and
 * Alt+Down switch between above, below and inside, Enter (or Tab) runs,
 * Escape closes. While a choice is selected, a grey line marks where it goes.
 *
 * An insertion is written at once (/__dev/ast-insert) and the new element
 * opens in its own editor on the rebuilt page (core.ts openInEditor): text
 * for typing, a formula in MathLive, rules in the rule editor, a section at
 * its title, and so on. A delete hides the block at
 * once, writes /__dev/ast-remove, and offers Undo (or Ctrl+Z) for a while:
 * the server's answer holds the splice that puts the bytes back, which
 * /__dev/ast-splice applies only to the file the delete wrote.
 */

import type { Insertion, Side } from "../../build/prose/insertions";
import type { ViewFile } from "../../build/prose/view";
import { ADD_EVENT, blockAt, DELETE_EVENT, markStale, setPaletteOpen, showInsertLine, type Block, type BlockRequest } from "./blocks";
import { placeInView } from "./cell-editor";
import { addStyles, errorBox, onContentSwapped, openInEditor, registerBusy } from "./core";
import { settled } from "./pending";
import { elementOf, findById, postDev, rememberAcrossReload, setView, takeRemembered, type DevAnswer } from "./views";

/** Where the page opens what the palette inserted, across the rebuild that follows. */
const OPEN_KEY = "dev-block-insert-open";

/** How the palette names a block kind in "Delete this …". */
const KIND_NAME: Readonly<Record<string, string>> = {
  p: "paragraph", li: "list item", ul: "list", ol: "list", blockquote: "quotation", hr: "rule",
  subtree: "section", "#math-display": "formula", codeblock: "code block", infrule: "rule derivation",
  texfig: "figure", ltexfig: "figure", tex: "figure", grammar: "grammar", table: "table", embed: "embed",
};

const kindName = (kind: string): string => KIND_NAME[kind] ?? kind.replace(/^#/, "");

/** How long Undo stays offered after a delete. */
const UNDO_MS = 15_000;

/** POST `body` to `/__dev/<route>` for `file`. */
const post = (route: string, file: string, body: unknown): Promise<DevAnswer> => postDev(route, { file }, body);

const fail = (el: HTMLElement, message: string): void => {
  const host = el.isConnected ? el : document.body;
  host.querySelector(":scope > .dev-source-error")?.remove();
  const box = errorBox(message);
  box.addEventListener("click", () => box.remove());
  host.append(box);
};

/** The block as the file is now: a pending move is written first, and the block's node id may change with it. */
const current = async (block: Block): Promise<Block | null> => {
  await settled(block.file);
  return blockAt(block.el);
};

// ---- the palette

interface Row {
  readonly key: string;
  readonly label: string;
  /** Shown at the end of the row: the command's name, or nothing. */
  readonly hint: string;
  /** Said under the label: where an insertion goes. */
  readonly where: string;
  readonly words: readonly string[];
  /** The insertion, for drawing its place; null for a command. */
  readonly insertion: Insertion | null;
  readonly run: () => void;
}

interface Palette {
  readonly block: Block;
  readonly el: HTMLElement;
  readonly input: HTMLInputElement;
  readonly list: HTMLElement;
  /** Above, Below, Inside: which side the list shows. */
  readonly sides: HTMLElement;
  side: Side;
  /** What may go on each side; null until it arrives, or the reason there is nothing. */
  all: readonly Insertion[] | string | null;
  /** The rows for the current side. */
  rows: readonly Row[] | string | null;
  shown: readonly Row[];
  selected: number;
  /** Where focus was before, to give it back on Escape. */
  readonly back: Element | null;
}

let palette: Palette | null = null;
let working = false;

/** How a place is said: "after this paragraph", "before the list", "at the end of this section". */
const where = (side: Side, kind: string, own: boolean): string => {
  const name = kindName(kind);
  if (side === "inside") return `at the end of this ${name}`;
  return `${side === "after" ? "after" : "before"} ${own ? "this" : "the"} ${name}`;
};

const SIDE_LABEL: Readonly<Record<Side, string>> = { before: "Above", after: "Below", inside: "Inside" };

/** How well `row` matches `query`: 0 its name starts so, 1 a word of its label does, 2 its label holds it; null not at all. */
const rank = (row: Row, query: string): number | null => {
  if (query === "" || row.words[0]?.startsWith(query) === true) return 0;
  if (row.words.some((w) => w.startsWith(query))) return 1;
  return row.label.toLowerCase().includes(query) ? 2 : null;
};

/** Draw the line where the selected insertion would go: after the sibling it follows. */
const drawPlace = (p: Palette): void => {
  const row = p.shown[p.selected];
  // Nothing chosen yet: under the block. A command (delete) adds nothing: no line.
  if (row === undefined) { showInsertLine(p.block.el); return; }
  if (row.insertion === null) { showInsertLine(null); return; }
  const { file, view } = p.block;
  const target = findById(view, row.insertion.targetId);
  const element = (n: typeof target): HTMLElement | null => (n === undefined ? null : elementOf(file, n));
  const previous = element(target?.children[row.insertion.index - 1]);
  const next = element(target?.children[row.insertion.index]);
  // Below what it follows; above what it precedes when it goes first; under its container when that is empty.
  if (previous !== null) showInsertLine(previous);
  else if (next === null) showInsertLine(element(target) ?? p.block.el);
  else showInsertLine(next, "above");
};

const render = (p: Palette): void => {
  const query = p.input.value.trim().toLowerCase().replace(/^\\/, "");
  if (typeof p.rows === "string" || p.rows === null) {
    const note = document.createElement("div");
    note.className = "dev-palette-note";
    note.textContent = p.rows ?? "Loading…";
    p.list.replaceChildren(note);
    p.shown = [];
    return;
  }
  const shown = p.rows
    .map((row, i) => ({ row, i, score: rank(row, query) }))
    .filter((r): r is { row: Row; i: number; score: number } => r.score !== null)
    .sort((a, b) => a.score - b.score || a.i - b.i)
    .map((r) => r.row);
  if (shown.map((r) => r.key).join(",") !== p.shown.map((r) => r.key).join(",")) p.selected = 0;
  p.shown = shown;
  if (shown.length === 0) {
    const note = document.createElement("div");
    note.className = "dev-palette-note";
    note.textContent = "Nothing by that name can go here.";
    p.list.replaceChildren(note);
  } else {
    p.list.replaceChildren(...shown.map((row, i) => {
      const item = document.createElement("div");
      item.className = "dev-palette-item";
      item.setAttribute("role", "option");
      item.id = `dev-palette-${row.key}`;
      item.dataset["key"] = row.key;
      item.setAttribute("aria-selected", String(i === p.selected));
      const label = document.createElement("span");
      label.textContent = row.label;
      const hint = document.createElement("code");
      hint.textContent = row.hint;
      item.append(label, hint);
      if (row.where !== "") {
        const where = document.createElement("span");
        where.className = "dev-palette-where";
        where.textContent = row.where;
        item.append(where);
      }
      item.addEventListener("mouseenter", () => { p.selected = i; mark(p); });
      item.addEventListener("click", () => { row.run(); });
      return item;
    }));
  }
  mark(p);
};

const mark = (p: Palette): void => {
  for (const [i, item] of [...p.list.querySelectorAll(".dev-palette-item")].entries()) item.setAttribute("aria-selected", String(i === p.selected));
  const row = p.shown[p.selected];
  if (row === undefined) p.input.removeAttribute("aria-activedescendant");
  else p.input.setAttribute("aria-activedescendant", `dev-palette-${row.key}`);
  p.list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  drawPlace(p);
};

const close = (restoreFocus = false): void => {
  const p = palette;
  palette = null;
  showInsertLine(null);
  if (p === null) return;
  p.el.remove();
  if (restoreFocus && p.back instanceof HTMLElement && p.back.isConnected) p.back.focus();
};

const rowsFor = (block: Block, insertions: readonly Insertion[]): Row[] => [
  ...insertions.map((insertion): Row => ({
    key: `insert-${insertion.name}`,
    label: insertion.label,
    hint: `\\${insertion.name}`,
    where: where(insertion.side, insertion.after, insertion.after === block.node.kind),
    words: [insertion.name, ...insertion.label.toLowerCase().split(/\s+/)],
    insertion,
    run: () => { void insertAt(block, insertion); },
  })),
  {
    key: "delete",
    label: `Delete this ${kindName(block.node.kind)}`,
    hint: "Del",
    where: "",
    words: ["delete", "remove"],
    insertion: null,
    run: () => { close(); void deleteBlock(block); },
  },
];

/** Show the rows for side `side`, and which sides have any. */
const showSide = (p: Palette, side: Side): void => {
  p.side = side;
  const all = p.all;
  p.rows = typeof all === "string" || all === null ? all : rowsFor(p.block, all.filter((i) => i.side === side));
  for (const button of p.sides.querySelectorAll<HTMLButtonElement>("button")) {
    const own = button.dataset["side"] as Side;
    button.setAttribute("aria-checked", String(own === side));
    // Inside shows only where something may go inside.
    button.hidden = own === "inside" && (typeof all === "string" || all === null || !all.some((i) => i.side === "inside"));
  }
  p.selected = 0;
  render(p);
};

/** Show the next side, stepping `by` through above, below and inside (where it applies). */
const stepSide = (p: Palette, by: 1 | -1): void => {
  const open = [...p.sides.querySelectorAll<HTMLButtonElement>("button:not([hidden])")].map((b) => b.dataset["side"] as Side);
  const next = open[open.indexOf(p.side) + by];
  if (next !== undefined) showSide(p, next);
};

const loadRows = async (p: Palette): Promise<void> => {
  const fresh = await current(p.block);
  if (palette !== p) return;
  if (fresh === null) { p.all = "This block is no longer in the file's tree."; showSide(p, p.side); return; }
  const answer = await post("ast-insertions", fresh.file, { digest: fresh.view.digest, id: fresh.node.id, sides: "all" });
  if (palette !== p) return;
  // Refused (the file changed under a page not yet rebuilt, say): the reason, not an empty list.
  const all = answer.ok ? (answer.body["insertions"] as readonly Insertion[] | undefined) ?? [] : `Nothing can be added now: ${answer.reason}.`;
  // The palette acts on the block as the file now has it.
  palette = { ...p, block: fresh, all };
  showSide(palette, p.side);
};

const sideSwitch = (): HTMLElement => {
  const sides = document.createElement("div");
  sides.className = "dev-palette-sides";
  sides.setAttribute("role", "radiogroup");
  sides.setAttribute("aria-label", "Where");
  for (const side of ["before", "after", "inside"] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset["side"] = side;
    button.setAttribute("role", "radio");
    button.textContent = SIDE_LABEL[side];
    button.tabIndex = -1;
    button.addEventListener("click", () => { if (palette !== null) { showSide(palette, side); palette.input.focus(); } });
    sides.append(button);
  }
  // A press here must not blur the field.
  sides.addEventListener("mousedown", (event) => { event.preventDefault(); });
  return sides;
};

const openPalette = ({ block, at, touch, side }: BlockRequest): void => {
  close();
  const el = document.createElement("div");
  el.className = "dev-palette";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Add a block");
  const input = document.createElement("input");
  input.type = "text";
  input.className = "dev-palette-input";
  input.placeholder = "Add a block: type a name (p, ul, ol, …)";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "dev-palette-list");
  input.autocomplete = "off";
  input.spellcheck = false;
  const list = document.createElement("div");
  list.className = "dev-palette-list";
  list.id = "dev-palette-list";
  list.setAttribute("role", "listbox");
  const sides = sideSwitch();
  el.append(sides, input, list);
  // A press in the list must not blur the field.
  list.addEventListener("mousedown", (event) => { event.preventDefault(); });
  document.body.append(el);
  const p: Palette = { block, el, input, list, sides, side, all: null, rows: null, shown: [], selected: 0, back: document.activeElement };
  palette = p;
  showSide(p, side);
  showInsertLine(block.el);
  placeInView(el, at.left - window.scrollX, at.top - window.scrollY + 6, block.el.getBoundingClientRect().top);
  input.addEventListener("input", () => { if (palette !== null) render(palette); });
  input.addEventListener("keydown", (event) => { onPaletteKey(event); });
  // By touch the list is tapped; focusing the field would raise the keyboard over it.
  if (!touch) input.focus();
  void loadRows(p);
};

const onPaletteKey = (event: KeyboardEvent): void => {
  const p = palette;
  if (p === null) return;
  switch (event.key) {
    case "ArrowDown":
    case "ArrowUp": {
      event.preventDefault();
      if (event.altKey) { stepSide(p, event.key === "ArrowDown" ? 1 : -1); return; }
      if (p.shown.length === 0) return;
      p.selected = (p.selected + (event.key === "ArrowDown" ? 1 : p.shown.length - 1)) % p.shown.length;
      mark(p);
      return;
    }
    case "Enter":
    case "Tab": {
      const row = p.shown[p.selected];
      // Tab with nothing to choose leaves the field as Tab does.
      if (row === undefined && event.key === "Tab") { close(); return; }
      event.preventDefault();
      row?.run();
      return;
    }
    case "Escape": {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    default:
  }
};

// ---- writing

/** After the rebuild an insertion caused: open what it made in the editor that takes it, or the first part of it one takes. */
const openInserted = async (): Promise<void> => {
  const kept = await takeRemembered(OPEN_KEY);
  if (kept === null) return;
  kept.el.scrollIntoView({ block: "nearest" });
  for (const el of [kept.el, ...kept.el.querySelectorAll<HTMLElement>("[data-src]")]) if (await openInEditor(el)) return;
};

const insertAt = async (block: Block, insertion: Insertion): Promise<void> => {
  close();
  if (working) return;
  working = true;
  try {
    const answer = await post("ast-insert", block.file, { digest: block.view.digest, id: block.node.id, name: insertion.name, side: insertion.side });
    if (!answer.ok) { fail(block.el, `Not inserted: ${answer.reason}.`); return; }
    // The page's spans are stale until the rebuild; the new element opens on the page it brings.
    markStale();
    const { focus, view } = answer.body as { focus?: unknown; view?: ViewFile };
    if (view !== undefined) setView(block.file, view);
    if (typeof focus === "string") rememberAcrossReload(OPEN_KEY, block.file, focus);
  } finally {
    working = false;
  }
};

interface Undo {
  readonly file: string;
  readonly splice: Readonly<Record<string, unknown>>;
  readonly el: HTMLElement;
  readonly timer: number;
}

let undo: Undo | null = null;

const toast = document.createElement("div");
toast.className = "dev-toast";
toast.setAttribute("role", "status");
toast.hidden = true;

const showToast = (message: string, action?: { readonly label: string; readonly run: () => void }): void => {
  const text = document.createElement("span");
  text.textContent = message;
  toast.replaceChildren(text);
  if (action !== undefined) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dev-toast-action";
    button.textContent = action.label;
    button.addEventListener("click", action.run);
    toast.append(button);
  }
  toast.hidden = false;
};

const dropUndo = (): void => {
  if (undo !== null) window.clearTimeout(undo.timer);
  undo = null;
  toast.hidden = true;
};

const deleteBlock = async (block: Block): Promise<void> => {
  if (working) return;
  working = true;
  try {
    const fresh = await current(block);
    if (fresh === null) { fail(block.el, "Not deleted: this block is no longer in the file's tree."); return; }
    const answer = await post("ast-remove", fresh.file, { digest: fresh.view.digest, id: fresh.node.id });
    if (!answer.ok) { fail(fresh.el, `Not deleted: ${answer.reason}.`); return; }
    markStale();
    // Gone from the page at once; the rebuild brings the page without it.
    fresh.el.style.display = "none";
    const { undo: splice, view } = answer.body as { undo?: Record<string, unknown>; view?: ViewFile };
    if (view !== undefined) setView(fresh.file, view);
    dropUndo();
    const name = kindName(fresh.node.kind);
    if (splice === undefined) { showToast(`Deleted the ${name}.`); return; }
    undo = { file: fresh.file, splice, el: fresh.el, timer: window.setTimeout(dropUndo, UNDO_MS) };
    showToast(`Deleted the ${name}.`, { label: "Undo", run: () => { void undoDelete(); } });
  } finally {
    working = false;
  }
};

const undoDelete = async (): Promise<void> => {
  const u = undo;
  if (u === null || working) return;
  dropUndo();
  working = true;
  try {
    const answer = await post("ast-splice", u.file, u.splice);
    if (!answer.ok) { showToast(`Not undone: ${answer.reason}.`); return; }
    markStale();
    u.el.style.removeProperty("display");
    const { view } = answer.body as { view?: ViewFile };
    if (view !== undefined) setView(u.file, view);
    showToast("Restored.");
    window.setTimeout(() => { if (undo === null) toast.hidden = true; }, 2500);
  } finally {
    working = false;
  }
};

/** Ctrl+Z (Cmd+Z) undoes the last delete while Undo is offered, unless focus is in something that edits text. */
const onUndoKey = (event: KeyboardEvent): void => {
  if (undo === null || event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey) || event.shiftKey) return;
  const at = event.target instanceof HTMLElement ? event.target : null;
  if (at !== null && (at.isContentEditable || at.closest("input, textarea, math-field") !== null)) return;
  event.preventDefault();
  void undoDelete();
};

export const initBlockInsert = (): void => {
  addStyles(`
.dev-palette {
  position: absolute; z-index: 1000; inline-size: min(20rem, calc(100vw - 16px));
  display: flex; flex-direction: column; gap: 4px; padding: 4px;
  font: 0.8125rem/1.25 system-ui, sans-serif; color: var(--text-color, #1b1b21);
  background: var(--bg-color, #fff); border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  border-radius: var(--radius-md, 6px); box-shadow: 0 6px 20px color-mix(in srgb, #000 18%, transparent);
}
.dev-palette-sides { display: flex; gap: 2px; padding: 2px; border-radius: 5px; background: color-mix(in srgb, currentColor 7%, transparent); }
.dev-palette-sides button {
  flex: 1; min-block-size: 24px; padding-inline: 8px; font: inherit; font-size: 0.75rem; color: inherit;
  background: transparent; border: 0; border-radius: 4px; cursor: pointer; opacity: 0.75;
}
.dev-palette-sides button[hidden] { display: none; }
.dev-palette-sides button[aria-checked="true"] { opacity: 1; font-weight: 600; background: var(--bg-color, #fff); box-shadow: 0 1px 2px color-mix(in srgb, #000 15%, transparent); }
@media (pointer: coarse) { .dev-palette-sides button { min-block-size: 40px; } }
.dev-palette-input {
  min-block-size: 28px; padding-inline: 8px; font: inherit; color: inherit;
  background: transparent; border: 0; border-block-end: 1px solid color-mix(in srgb, currentColor 14%, transparent); outline: none;
}
.dev-palette-list { display: flex; flex-direction: column; min-block-size: 0; overflow-y: auto; }
.dev-palette-item {
  display: grid; grid-template-columns: 1fr auto; align-items: center; column-gap: 12px;
  min-block-size: 28px; padding-inline: 8px; border-radius: 4px; cursor: pointer;
}
.dev-palette-item[aria-selected="true"] { background: color-mix(in srgb, var(--link-color, #174d8b) 14%, transparent); }
.dev-palette-item code { font: 0.75rem/1 ui-monospace, monospace; opacity: 0.75; }
.dev-palette-where { grid-column: 1 / -1; margin-block-start: -2px; padding-block-end: 4px; font-size: 0.75rem; opacity: 0.7; }
.dev-palette-note { padding: 6px 8px; font-size: 0.75rem; opacity: 0.75; }
@media (pointer: coarse) { .dev-palette-item, .dev-palette-input { min-block-size: 44px; } }
.dev-toast {
  position: fixed; z-index: 1000; inset-block-end: 16px; inset-inline-start: 50%; translate: -50% 0;
  display: flex; align-items: center; gap: 12px; padding: 6px 6px 6px 12px;
  font: 0.8125rem/1.25 system-ui, sans-serif; color: var(--bg-color, #fff);
  background: color-mix(in srgb, var(--text-color, #1b1b21) 88%, transparent); border-radius: var(--radius-md, 6px);
}
.dev-toast[hidden] { display: none; }
.dev-toast-action {
  min-block-size: 28px; padding-inline: 10px; font: inherit; font-weight: 600; color: inherit;
  background: color-mix(in srgb, var(--bg-color, #fff) 16%, transparent); border: 0; border-radius: 4px; cursor: pointer;
}
`);
  document.body.append(toast);
  setPaletteOpen(() => palette !== null);
  document.addEventListener(ADD_EVENT, (event) => { openPalette((event as CustomEvent<BlockRequest>).detail); });
  document.addEventListener(DELETE_EVENT, (event) => { void deleteBlock((event as CustomEvent<BlockRequest>).detail.block); });
  // A press outside the palette closes it.
  document.addEventListener("pointerdown", (event) => {
    if (palette !== null && !palette.el.contains(event.target as Node)) close();
  }, true);
  document.addEventListener("keydown", onUndoKey);
  // The palette's block is gone with the old page; what it inserted opens on the new one.
  onContentSwapped(() => { close(); void openInserted(); });
  void openInserted();
  registerBusy(() => palette !== null || working);
};
