/*
 * Adding and deleting blocks from the page (TASK-1.16).
 *
 * The + beside a block's handle (blocks.ts), / on a focused handle, or Alt+N
 * (Alt+Shift+N for above) opens a palette under the block: a filter field over
 * the elements the AST editor lets go below it, above it, or inside it at the
 * end (/__dev/ast-insertions, the catalogue the typed backslash prefix also
 * offers, src/build/prose/insertions.ts), and a command to delete the
 * block. Typing filters by name or label, the arrows choose, Alt+Up and
 * Alt+Down switch between above, below and inside, Enter (or Tab) runs,
 * Escape closes. While a choice is selected, a grey line marks where it goes.
 *
 * A click on a block's handle (blocks.ts MENU_EVENT) opens the same palette
 * with the block's own actions instead (TASK-1.35): Delete first, then adding
 * a block below or above (which opens the palette above), the table's row and
 * column edits in a table, and Merge columns in a column.
 *
 * An insertion is written at once (/__dev/ast-insert) and the new element
 * opens in its own editor on the rebuilt page (core.ts openInEditor): text
 * for typing, a formula in MathLive, rules in the rule editor, a section at
 * its title, and so on. A delete hides the block at
 * once, writes /__dev/ast-remove, and offers Undo (or Ctrl+Z) for a while:
 * the server's answer holds the splice that puts the bytes back, which
 * /__dev/ast-splice applies only to the file the delete wrote. A macro whose
 * signature has arguments opens its form before it is written, and a call of
 * one offers Edit arguments in its block's menu (macro-form.ts, TASK-1.24). Delete, undo,
 * a table's row and column edits and merging columns follow their write on the
 * page (the answer's `edit`, respan.ts), so the page stays editable until the
 * rebuild; when the page cannot follow, it waits for the rebuild (markStale).
 */

import type { Param } from "@forester/core";
import type { Insertion, Side } from "../../build/prose/insertions";
import { formatSourceSpan, type SpanEdit } from "../../build/source-span";
import type { ViewFile, ViewNode } from "../../build/prose/view";
import { ADD_EVENT, blockAt, DELETE_EVENT, markStale, MENU_EVENT, setPaletteOpen, showInsertLine, type Block, type BlockRequest } from "./blocks";
import { placeInView } from "./cell-editor";
import { addStyles, errorBox, onContentSwapped, openInEditor, registerBusy, shiftPageSpans } from "./core";
import { settled } from "./pending";
import { initMacroForm, openMacroForm } from "./macro-form";
import { menuRow } from "./menu-row";
import { editorOpened, initEmptyConstructs, watchInserted } from "./empty";
import { noteTableStyle, carryTableStyle } from "./table-style";
import type { TableOp } from "../../build/prose/table";
import { followWrite, restoreSpans, stashSpans } from "./respan";
import { applyTableOp, respanRows, tableIdOf } from "./table-live";
import { holdKeys, replayHeldKeys, setMacroForm } from "./text";
import { hideToast, initToast, showToast } from "../toast";
import { elementOf, findById, postDev, rememberAcrossReload, setView, takeRemembered, type DevAnswer } from "./views";

/** Where the page opens what the palette inserted, across the rebuild that follows. */
const OPEN_KEY = "dev-block-insert-open";

/** How the palette names a block kind in "Delete this …". */
const KIND_NAME: Readonly<Record<string, string>> = {
  p: "paragraph", li: "list item", ul: "list", ol: "list", blockquote: "quotation", hr: "rule",
  subtree: "section", "#math-display": "formula", codeblock: "code block", infrule: "rule derivation",
  texfig: "figure", ltexfig: "figure", tex: "figure", grammar: "grammar", table: "table", embed: "embed",
  cols: "columns", "cols-ratio": "columns", col: "column",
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
      const item = menuRow("dev-palette-item", "dev-palette-where", row.label, row.hint, row.where);
      item.id = `dev-palette-${row.key}`;
      item.dataset["key"] = row.key;
      item.setAttribute("aria-selected", String(i === p.selected));
      item.addEventListener("mouseenter", () => { p.selected = i; mark(p); });
      item.addEventListener("click", () => { row.run(); });
      return item;
    }));
  }
  mark(p);
};

const mark = (p: Palette): void => {
  for (const [i, item] of [...p.list.querySelectorAll(".dev-palette-item")].entries()) {
    item.setAttribute("aria-selected", String(i === p.selected));
    if (i === p.selected) item.scrollIntoView({ block: "nearest" });
  }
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

/** The `\cols` block that is `id` or holds it (a block inside a column), if any. */
const columnsAround = (view: ViewFile, id: string): ViewNode | undefined => {
  const steps = id.split(".");
  for (let n = steps.length; n > 0; n -= 1) {
    const node = findById(view, steps.slice(0, n).join("."));
    if (node?.kind === "cols" || node?.kind === "cols-ratio") return node;
  }
  return undefined;
};

const rowsFor = (block: Block, insertions: readonly Insertion[]): Row[] => [
  // An element that needs an address (\\transclude's tree) is offered where one can be picked: the paragraph editor's \\ menu.
  // A macro whose signature has arguments opens its form first (macro-form.ts).
  ...insertions.filter((insertion) => insertion.takes !== "address").map((insertion): Row => ({
    key: `insert-${insertion.name}`,
    label: insertion.label,
    hint: `\\${insertion.name}`,
    where: where(insertion.side, insertion.after, insertion.after === block.node.kind),
    words: [insertion.name, ...insertion.label.toLowerCase().split(/\s+/)],
    insertion,
    run: () => { if (insertion.takes === "args") insertWithForm(block, insertion); else void insertAt(block, insertion); },
  })),
  ...tableRows(block),
  ...(columnsAround(block.view, block.node.id) === undefined ? [] : [{
    key: "merge-columns",
    label: "Merge columns",
    hint: "",
    where: "into one column of blocks",
    words: ["merge", "columns", "cols", "unsplit"],
    insertion: null,
    run: () => { close(); void mergeColumns(block); },
  }]),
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

/** The block's own actions, for a click on its handle: delete it, add next to it, and its table or column edits. */
const actionRows = (request: BlockRequest): Row[] => {
  const { block } = request;
  const add = (side: "after" | "before", label: string, hint: string): Row => ({
    key: `add-${side}`, label, hint, where: where(side, block.node.kind, true), words: ["add", "insert", "new", side === "after" ? "below" : "above"],
    insertion: null, run: () => { close(); openPalette({ ...request, side }); },
  });
  // With no insertions, rowsFor gives the commands alone: the table's, Merge columns, and Delete last.
  const commands = rowsFor(block, []);
  return [
    ...commands.filter((row) => row.key === "delete"),
    ...(block.node.form === true ? [{
      key: "edit-args", label: "Edit arguments", hint: "", where: `of this \\${block.node.kind}`, words: ["edit", "arguments", "args", block.node.kind],
      insertion: null, run: () => { close(); void editArgs(block); },
    }] : []),
    add("after", "Add a block below", "/"),
    add("before", "Add a block above", ""),
    ...commands.filter((row) => row.key !== "delete"),
  ];
};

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

/**
 * Open the palette under `at`: what may be added on `side` (and Delete), or with
 * `actions`, the block's own actions (a click on its handle).
 */
const openPalette = (request: BlockRequest, actions = false): void => {
  const { block, at, touch, side } = request;
  close();
  const el = document.createElement("div");
  el.className = "dev-palette";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", actions ? "Block actions" : "Add a block");
  const input = document.createElement("input");
  input.type = "text";
  input.className = "dev-palette-input";
  input.placeholder = actions ? `This ${kindName(block.node.kind)}: type to filter` : "Add a block: type a name (p, ul, ol, …)";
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
  // The actions act on the block itself: no side to choose.
  el.append(...(actions ? [] : [sides]), input, list);
  // A press in the list must not blur the field.
  list.addEventListener("mousedown", (event) => { event.preventDefault(); });
  document.body.append(el);
  const p: Palette = { block, el, input, list, sides, side, all: null, rows: null, shown: [], selected: 0, back: document.activeElement };
  palette = p;
  if (actions) p.rows = actionRows(request);
  else showSide(p, side);
  showInsertLine(actions ? null : block.el);
  placeInView(el, at.left - window.scrollX, at.top - window.scrollY + 6, block.el.getBoundingClientRect().top);
  input.addEventListener("input", () => { if (palette !== null) render(palette); });
  input.addEventListener("keydown", (event) => { onPaletteKey(event); });
  // By touch the list is tapped; focusing the field would raise the keyboard over it.
  if (!touch) input.focus();
  if (actions) render(p);
  else void loadRows(p);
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
  for (const el of [kept.el, ...kept.el.querySelectorAll<HTMLElement>("[data-src]")]) {
    if (await openInEditor(el)) { editorOpened(kept.file); await replayHeldKeys(); return; }
  }
  await replayHeldKeys();
};

/** The kinds drawn on the page before the rebuild brings them: an empty one is plain markup. */
const DRAWN = new Set(["p", "li"]);
/** How long a drawn insertion waits for its rebuild before it says so. */
const DRAWN_MS = 30_000;

/**
 * Draw the inserted element where the file now has it, before the rebuild: an
 * empty paragraph or item, marked as on its way, with what is typed meanwhile
 * shown in it (the keys themselves are held and typed into the real element
 * when it opens). Placed by its neighbour in the view the page was drawn from:
 * the siblings before the insertion keep their ids. The rebuild's swap replaces it.
 */
/** Put an empty element of the inserted kind where the file now has it; null when it is not a kind drawn here or its place is not on the page. */
const placeInserted = (block: Block, view: ViewFile, focus: string): { readonly el: HTMLElement; readonly node: NonNullable<ReturnType<typeof findById>> } | null => {
  const node = findById(view, focus);
  if (node === undefined || !DRAWN.has(node.kind)) return null;
  const steps = focus.split(".");
  const index = Number(steps.at(-1));
  const parent = steps.slice(0, -1).join(".");
  const before = index > 0 ? findById(block.view, `${parent}.${index - 1}`) : undefined;
  const after = index === 0 ? findById(block.view, `${parent}.0`) : undefined;
  const anchor = before === undefined ? (after === undefined ? null : elementOf(block.file, after)) : elementOf(block.file, before);
  if (anchor === null) return null;
  const el = document.createElement(node.kind);
  el.className = "dev-inserting";
  el.setAttribute("aria-busy", "true");
  if (before === undefined) anchor.before(el); else anchor.after(el);
  return { el, node };
};

/**
 * Open the inserted element for typing at once: the page's spans shift past the
 * insertion (as after a text write), the drawn element takes the new node's
 * span from the answer's view, and the text editor opens on it. The rebuild's
 * swap waits while it is open. False when it did not open (the caller falls
 * back to waiting for the rebuild).
 */
const openLive = async (block: Block, placed: { readonly el: HTMLElement; readonly node: NonNullable<ReturnType<typeof findById>> }, edit: SpanEdit): Promise<boolean> => {
  shiftPageSpans(edit, placed.el);
  placed.el.dataset["src"] = formatSourceSpan({ file: block.file, start: placed.node.bytes.start, end: placed.node.bytes.end });
  placed.el.classList.remove("dev-inserting");
  placed.el.removeAttribute("aria-busy");
  if (!await openInEditor(placed.el)) return false;
  // The opener starts its session without waiting for it.
  for (let waited = 0; waited < 3000; waited += 50) {
    if (placed.el.classList.contains("dev-text-editing")) return true;
    if (placed.el.nextElementSibling?.classList.contains("dev-source-error") === true) return false;
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
  return false;
};

/**
 * The fallback: the drawn element waits for the rebuild, marked as on its way,
 * with what is typed meanwhile shown in it (the keys themselves are held and
 * typed into the real element when it opens after the swap).
 */
const holdForRebuild = (el: HTMLElement): void => {
  el.classList.add("dev-inserting");
  el.setAttribute("aria-busy", "true");
  holdKeys();
  const mirror = (event: KeyboardEvent): void => {
    if (!el.isConnected) { window.removeEventListener("keydown", mirror, true); return; }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length === 1) el.textContent = `${el.textContent ?? ""}${event.key}`;
    else if (event.key === "Backspace") el.textContent = (el.textContent ?? "").slice(0, -1);
  };
  window.addEventListener("keydown", mirror, true);
  window.setTimeout(() => {
    if (!el.isConnected) return;
    window.removeEventListener("keydown", mirror, true);
    fail(el, "Inserted in the file, but the page has not rebuilt yet: reload to see it.");
  }, DRAWN_MS);
};

/**
 * Insert `insertion` from `block`, with `args` for a macro's form. A refusal is shown on the block, or with
 * `args`, returned for the form to show; null when written.
 */
const insertAt = async (block: Block, insertion: Insertion, args?: readonly string[]): Promise<string | null> => {
  close();
  if (working) return "another edit is being written";
  working = true;
  try {
    const request = { digest: block.view.digest, id: block.node.id, name: insertion.name, side: insertion.side, ...(args === undefined ? {} : { args }) };
    const answer = await post("ast-insert", block.file, request);
    if (!answer.ok) {
      if (args !== undefined) return answer.reason;
      fail(block.el, `Not inserted: ${answer.reason}.`);
      return answer.reason;
    }
    const { focus, view, edit } = answer.body as { focus?: unknown; view?: ViewFile; edit?: SpanEdit };
    if (view !== undefined) setView(block.file, view);
    // Taken back if its editor closes with it as inserted (empty.ts); a macro written from its form was filled in.
    if (view !== undefined && args === undefined) watchInserted(block.file, view, `${insertion.targetId}.${insertion.index}`);
    const placed = typeof focus === "string" && view !== undefined ? placeInserted(block, view, focus) : null;
    // Typed into at once when its place and span are known: no wait for the rebuild.
    if (placed !== null && edit !== undefined && await openLive(block, placed, edit)) { editorOpened(block.file); return null; }
    // Otherwise the page's spans are stale until the rebuild, and the new element opens on the page it brings.
    markStale();
    if (typeof focus === "string") rememberAcrossReload(OPEN_KEY, block.file, focus);
    if (placed !== null) holdForRebuild(placed.el);
    return null;
  } finally {
    working = false;
  }
};

/** Open `insertion`'s form, and insert it from the block as the file has it when the form is submitted. */
const insertWithForm = (block: Block, insertion: Insertion): void => {
  close();
  openMacroForm({
    file: block.file, name: insertion.name, params: insertion.params ?? [], anchor: block.el, offset: block.node.bytes.end, action: "Insert",
    submit: async (args) => {
      const fresh = await current(block);
      return fresh === null ? "The block is no longer in the file's tree: open the palette again." : insertAt(fresh, insertion, args);
    },
  });
};

/** Open the form on the arguments of the macro call `block`, and write them when it is submitted. */
const editArgs = async (block: Block): Promise<void> => {
  const fresh = await current(block);
  if (fresh === null) { fail(block.el, "This block is no longer in the file's tree."); return; }
  const answer = await post("macro-args", fresh.file, { digest: fresh.view.digest, id: fresh.node.id });
  if (!answer.ok) { fail(fresh.el, `Cannot edit the arguments: ${answer.reason}.`); return; }
  const { name, params, values } = answer.body as { name: string; params: readonly Param[]; values: readonly string[] };
  openMacroForm({
    file: fresh.file, name, params, values, anchor: fresh.el, offset: fresh.node.bytes.end, action: "Save",
    submit: async (args) => {
      const now = await current(fresh);
      if (now === null) return "The block is no longer in the file's tree.";
      const written = await post("macro-args-set", now.file, { digest: now.view.digest, id: now.node.id, values: args });
      if (!written.ok) return written.reason;
      const { view } = written.body as { view?: ViewFile };
      if (view !== undefined) setView(now.file, view);
      // The page shows the old arguments until the rebuild draws the new ones.
      markStale();
      return null;
    },
  });
};

/** Row and column actions for a table's row or cell: rewrites of the whole table (src/build/prose/table.ts). */
const TABLE_ACTIONS: readonly { readonly op: TableOp; readonly label: string; readonly where: string; readonly words: readonly string[]; readonly cellOnly: boolean }[] = [
  { op: "row-before", label: "Row above", where: "a row of empty cells", words: ["row", "above", "insert"], cellOnly: false },
  { op: "row-after", label: "Row below", where: "a row of empty cells", words: ["row", "below", "insert"], cellOnly: false },
  { op: "row-up", label: "Move row up", where: "above the row before it", words: ["move", "row", "up"], cellOnly: false },
  { op: "row-down", label: "Move row down", where: "below the row after it", words: ["move", "row", "down"], cellOnly: false },
  { op: "row-delete", label: "Delete row", where: "with all its cells", words: ["delete", "row", "remove"], cellOnly: false },
  { op: "col-before", label: "Column left", where: "an empty cell in every row", words: ["column", "left", "insert"], cellOnly: true },
  { op: "col-after", label: "Column right", where: "an empty cell in every row", words: ["column", "right", "insert"], cellOnly: true },
  { op: "col-left", label: "Move column left", where: "in every row", words: ["move", "column", "left"], cellOnly: true },
  { op: "col-right", label: "Move column right", where: "in every row", words: ["move", "column", "right"], cellOnly: true },
  { op: "col-delete", label: "Delete column", where: "its cell in every row", words: ["delete", "column", "remove"], cellOnly: true },
];

const tableRows = (block: Block): Row[] => {
  const kind = block.node.kind;
  if (kind !== "td" && kind !== "th" && kind !== "tr") return [];
  return TABLE_ACTIONS.filter((a) => !a.cellOnly || kind !== "tr").map((a) => ({
    key: `table-${a.op}`, label: a.label, hint: "", where: a.where, words: [...a.words], insertion: null,
    run: () => { close(); void tableEdit(block, a.op); },
  }));
};

/** Open the element `focus` names in `view` in its editor, as the write that named it left the page. */
const openFocused = async (file: string, view: ViewFile, focus: string): Promise<void> => {
  const node = findById(view, focus);
  const el = node === undefined ? null : elementOf(file, node);
  if (el === null) return;
  el.scrollIntoView({ block: "nearest" });
  await openInEditor(el);
};

/**
 * A row or column rewrite: written, the table changed on the page to match and
 * the cell the write names opened at once, the table's style carried to its
 * new id once the rebuild comes. When the page cannot follow the write it is
 * marked stale and the cell opens after the rebuild.
 */
const tableEdit = async (block: Block, op: TableOp): Promise<void> => {
  if (working) return;
  working = true;
  try {
    const fresh = await current(block);
    if (fresh === null) { fail(block.el, "Not changed: this cell is no longer in the file's tree."); return; }
    noteTableStyle(fresh.el, op);
    const answer = await post("ast-typing", fresh.file, { digest: fresh.view.digest, op, id: fresh.node.id });
    if (!answer.ok) { fail(fresh.el, `Not changed: ${answer.reason}.`); return; }
    const { view, focus, edit } = answer.body as { view?: ViewFile; focus?: unknown; edit?: SpanEdit };
    if (view !== undefined) setView(fresh.file, view);
    const table = fresh.el.closest("table");
    const live = view !== undefined && edit !== undefined && table !== null
      && followWrite(edit, fresh.view, view, () => applyTableOp(fresh.el, op))
      && respanRows(table, tableIdOf(fresh.node.kind, fresh.node.id), view, fresh.file);
    if (live) {
      if (typeof focus === "string") await openFocused(fresh.file, view, focus);
      return;
    }
    markStale();
    if (typeof focus === "string") rememberAcrossReload(OPEN_KEY, fresh.file, focus);
  } finally {
    working = false;
  }
};

/** Replace the columns around `block` by their blocks, one after the other (an ast-typing rewrite). */
const mergeColumns = async (block: Block): Promise<void> => {
  if (working) return;
  working = true;
  try {
    const fresh = await current(block);
    const cols = fresh === null ? undefined : columnsAround(fresh.view, fresh.node.id);
    if (fresh === null || cols === undefined) { fail(block.el, "Not merged: these columns are no longer in the file's tree."); return; }
    const answer = await post("ast-typing", fresh.file, { digest: fresh.view.digest, op: "merge-columns", id: cols.id });
    if (!answer.ok) { fail(fresh.el, `Not merged: ${answer.reason}.`); return; }
    const { view, edit } = answer.body as { view?: ViewFile; edit?: SpanEdit };
    if (view !== undefined) setView(fresh.file, view);
    const colsEl = elementOf(fresh.file, cols);
    // The columns' blocks take the pair's place, in order.
    const live = view !== undefined && edit !== undefined && colsEl !== null
      && followWrite(edit, fresh.view, view, () => { colsEl.replaceWith(...colsEl.querySelectorAll(":scope > .col > *")); return true; });
    if (!live) markStale();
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

/** The toast showing the Undo, so that dropping the Undo hides that message and no later one. */
let undoToast: string | undefined;

const dropUndo = (): void => {
  if (undo !== null) window.clearTimeout(undo.timer);
  undo = null;
  if (undoToast !== undefined) hideToast(undoToast);
  undoToast = undefined;
};

/**
 * Delete `block`, offering Undo; `said` is how the toast puts it ("Deleted the paragraph."). With `asIs`
 * the block is taken as given (its view just read) rather than looked up again from its element, which
 * may draw only part of it (empty.ts).
 */
const deleteBlock = async (block: Block, said = "Deleted the", asIs = false): Promise<void> => {
  if (working) return;
  working = true;
  // Gone from the page at the press; back, with the reason, if the file keeps it. The rebuild brings the page without it.
  block.el.style.display = "none";
  const keep = (el: HTMLElement, message: string): void => { el.style.removeProperty("display"); fail(el, message); };
  try {
    const fresh = asIs ? block : await current(block);
    if (fresh === null) { keep(block.el, "Not deleted: this block is no longer in the file's tree."); return; }
    const answer = await post("ast-remove", fresh.file, { digest: fresh.view.digest, id: fresh.node.id });
    if (!answer.ok) { keep(fresh.el, `Not deleted: ${answer.reason}.`); return; }
    fresh.el.style.display = "none";
    const { undo: splice, view, edit } = answer.body as { undo?: Record<string, unknown>; view?: ViewFile; edit?: SpanEdit };
    if (view !== undefined) setView(fresh.file, view);
    // The page's spans follow the delete; the hidden block keeps its spans for an undo to give back.
    if (edit === undefined) {
      markStale();
    } else {
      stashSpans(fresh.el);
      shiftPageSpans(edit);
    }
    dropUndo();
    const name = kindName(fresh.node.kind);
    if (splice === undefined) { showToast(`${said} ${name}.`, { hideAfter: UNDO_MS }); return; }
    undo = { file: fresh.file, splice, el: fresh.el, timer: window.setTimeout(dropUndo, UNDO_MS) };
    undoToast = showToast(`${said} ${name}.`, { action: { label: "Undo", run: () => { void undoDelete(); } } });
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
    u.el.style.removeProperty("display");
    const { view, edit } = answer.body as { view?: ViewFile; edit?: SpanEdit };
    if (view !== undefined) setView(u.file, view);
    if (edit === undefined) {
      markStale();
    } else {
      // The rest of the page shifts past the restored bytes, then the block takes its old spans back.
      shiftPageSpans(edit);
      restoreSpans(u.el);
    }
    showToast("Restored.", { hideAfter: 2500 });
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
/* Rows: menu-row.ts. */
.dev-palette-note { padding: 6px 8px; font-size: 0.75rem; opacity: 0.75; }
@media (pointer: coarse) { .dev-palette-input { min-block-size: 44px; } }
/* An inserted element drawn before its rebuild: the editor's outline, dashed while it is on its way. */
.dev-inserting { min-block-size: 1lh; outline: 2px dashed var(--link-color, #174d8b); outline-offset: 3px; border-radius: 2px; }
`);
  initToast();
  initMacroForm();
  // A macro chosen in the paragraph editor's \\ menu opens the same form, under the paragraph it was typed in.
  setMacroForm((el, insertion) => {
    void blockAt(el).then((block) => { if (block === null) fail(el, "Not inserted: the block is no longer in the file's tree."); else insertWithForm(block, insertion); });
  });
  // An insert left as it was is taken back with the delete's own Undo; an empty construct that stays is drawn.
  initEmptyConstructs((block) => deleteBlock(block, "Removed the empty", true));
  setPaletteOpen(() => palette !== null);
  document.addEventListener(ADD_EVENT, (event) => { openPalette((event as CustomEvent<BlockRequest>).detail); });
  document.addEventListener(MENU_EVENT, (event) => { openPalette((event as CustomEvent<BlockRequest>).detail, true); });
  document.addEventListener(DELETE_EVENT, (event) => { void deleteBlock((event as CustomEvent<BlockRequest>).detail.block); });
  // A press outside the palette closes it.
  document.addEventListener("pointerdown", (event) => {
    if (palette !== null && !palette.el.contains(event.target as Node)) close();
  }, true);
  document.addEventListener("keydown", onUndoKey);
  // The palette's block is gone with the old page; what it inserted opens on the new one.
  onContentSwapped(() => { close(); void openInserted(); void carryTableStyle(); });
  void openInserted();
  void carryTableStyle();
  registerBusy(() => palette !== null || working);
};
