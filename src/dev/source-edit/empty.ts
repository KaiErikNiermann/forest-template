/*
 * Empty constructs on the page (TASK-1.34).
 *
 * An element inserted from the block palette is written at once with its
 * template (`##{}`, `\p{}`, a list with one empty item: src/build/prose/insertions.ts),
 * before anything is typed into it. If its editor then closes with the element
 * still exactly as inserted, nothing was made: the insert is taken back (the
 * delete of insert.ts, with its Undo), so an untouched insert leaves no empty
 * construct behind. "Untouched" is the node's source being byte for byte what
 * the insert's own answer said it was, at the same place; any edit to it, or
 * any edit before it that moved it, keeps it.
 *
 * An existing element an edit empties out goes the same way, judged once no
 * editor is open: each write's range is noted (edited.ts), and the element it
 * left showing nothing is removed with Undo when it holds no place in a
 * structure (src/build/prose/emptied.ts: an emptied paragraph, formula, code
 * block, quotation or figure stub goes; the middle item of a list, a table
 * cell, a column and the only paragraph of a list item or section stay).
 * Those that stay, and empty elements written by hand, are shown instead: on
 * the dev page an empty paragraph, list item, formula, code block or table
 * cell is drawn as a dashed placeholder with its name, so an empty construct
 * never looks like an absent one. The published build is unchanged.
 *
 * "Empty" means nothing on the page, not no child nodes: \p{\em{}} draws a
 * paragraph holding an empty <em>, which has no box, so the paragraph would
 * be invisible yet in the file. A block counts as empty when it holds no text
 * but white space and nothing but empty \em, \strong and \code (markEmpty).
 * The paragraph editor drops such wrappers when it writes (text.ts
 * dropEmptyScopes): blocks are places, kept and shown when emptied; an inline
 * style is a property of its text and goes with it.
 */

import { emptiedBy } from "../../build/prose/emptied";
import type { ViewFile, ViewNode } from "../../build/prose/view";
import type { Block } from "./blocks";
import { addStyles } from "./core";
import { loadEdited, onEdited, saveEdited } from "./edited";
import { elementOf, findById, forgetView, viewOf } from "./views";

/** Where the inserted element waiting to be judged is kept, across the reload that opens some editors. */
const KEY = "dev-empty-insert";
/** How often the page looks whether the element's editor has closed. */
const POLL_MS = 400;
/** An editor that has not opened by then never will (an element with no editor, or one that failed to open). */
const OPEN_WITHIN_MS = 60_000;

interface Watch {
  readonly file: string;
  readonly kind: string;
  /** Its first byte, which an untouched element keeps. */
  readonly start: number;
  /** Its source as inserted. */
  readonly source: string;
  readonly at: number;
  /** Whether insert.ts has opened it in its editor: only that editor's closing is judged. */
  opened: boolean;
}

const load = (): Watch | null => {
  const raw = sessionStorage.getItem(KEY);
  if (raw === null) return null;
  const w = JSON.parse(raw) as Partial<Watch>;
  if (typeof w.file !== "string" || typeof w.kind !== "string" || typeof w.start !== "number"
    || typeof w.source !== "string" || typeof w.at !== "number" || typeof w.opened !== "boolean") {
    sessionStorage.removeItem(KEY);
    return null;
  }
  return w as Watch;
};

const save = (w: Watch | null): void => {
  if (w === null) sessionStorage.removeItem(KEY);
  else sessionStorage.setItem(KEY, JSON.stringify(w));
};

/**
 * The element the page draws for `node`, or for its first drawn descendant: a list inserted and
 * opened at once is drawn as its item alone until the rebuild (insert.ts placeInserted).
 */
const drawnFor = (file: string, node: ViewNode): HTMLElement | null => {
  const own = elementOf(file, node);
  if (own !== null) return own;
  for (const child of node.children) {
    const drawn = drawnFor(file, child);
    if (drawn !== null) return drawn;
  }
  return null;
};

/** What takes an element back: insert.ts's delete of the node as it is, with its own words and Undo. */
let takeBack: ((block: Block) => Promise<void>) | null = null;
let timer: number | null = null;
let checking = false;

/** The node of `view` that starts at `start` and is of `kind`, at any depth. */
const nodeStartingAt = (node: ViewNode, kind: string, start: number): ViewNode | undefined => {
  if (node.kind === kind && node.bytes.start === start) return node;
  for (const child of node.children) {
    if (child.bytes.start <= start && start < child.bytes.end) {
      const found = nodeStartingAt(child, kind, start);
      if (found !== undefined) return found;
    }
  }
  return undefined;
};

const stop = (): void => {
  if (timer !== null) window.clearInterval(timer);
  timer = null;
};

/** Judge the watched insert, once its editor has opened and closed again. */
const checkInsert = async (w: Watch): Promise<void> => {
  // Until insert.ts has opened it in its editor (editorOpened), and while anything is open or being written, nothing is judged.
  if (!w.opened) {
    if (Date.now() - w.at > OPEN_WITHIN_MS) save(null);
    return;
  }
  if (window.__sourceEdit?.busy() === true) return;
  // Its editor has closed: judge it on the file as it is now.
  forgetView(w.file);
  const view = await viewOf(w.file);
  if (view === null) return;
  const node = nodeStartingAt(view.root, w.kind, w.start);
  if (node?.excerpt !== w.source) { save(null); return; }
  const el = drawnFor(w.file, node);
  // Not drawn on this page yet (a rebuild on its way): judged again on the next look.
  if (el === null) return;
  save(null);
  if (takeBack !== null) await takeBack({ el, file: w.file, view, node });
};

/**
 * Judge what the editors wrote, once none is open: the first write that left an element empty
 * has it removed (emptiedBy); a write that left nothing empty is forgotten. One removal a look,
 * since it moves the bytes of the rest (their ranges follow it: edited.ts).
 */
const checkEdited = async (): Promise<void> => {
  if (window.__sourceEdit?.busy() === true) return;
  for (const e of loadEdited()) {
    forgetView(e.file);
    const view = await viewOf(e.file);
    if (view === null) return;
    const node = emptiedBy(view.root, e);
    const el = node === null ? null : drawnFor(e.file, node);
    // Emptied but not drawn on this page yet (a rebuild on its way): judged again on the next look, for a while.
    if (node !== null && el === null && Date.now() - e.at < OPEN_WITHIN_MS) return;
    saveEdited(loadEdited().filter((x) => x.file !== e.file || x.start !== e.start || x.end !== e.end));
    if (node !== null && el !== null) {
      if (takeBack !== null) await takeBack({ el, file: e.file, view, node });
      return;
    }
  }
};

const check = async (): Promise<void> => {
  const w = load();
  if (w !== null) { await checkInsert(w); return; }
  if (loadEdited().length === 0) { stop(); return; }
  await checkEdited();
};

const start = (): void => {
  timer ??= window.setInterval(() => {
    if (checking) return;
    checking = true;
    void check().finally(() => { checking = false; });
  }, POLL_MS);
};

/**
 * Watch the element an insert just wrote, `id` in the insert's answer `view`:
 * taken back if its editor closes with it unchanged.
 */
export const watchInserted = (file: string, view: ViewFile, id: string): void => {
  const node = findById(view, id);
  if (node === undefined) return;
  save({ file, kind: node.kind, start: node.bytes.start, source: node.excerpt, at: Date.now(), opened: false });
  start();
};

/**
 * The watched insert has opened in its editor (insert.ts says so once openInEditor took it, on this page
 * or on the rebuilt one): from now on, the first moment nothing is open or being written, it is judged.
 * Told rather than seen: an editor closed within one poll would never be seen open.
 */
export const editorOpened = (file: string): void => {
  const w = load();
  if (w?.file !== file || w.opened) return;
  save({ ...w, opened: true });
  start();
};

/** Blocks that are drawn as a placeholder when empty. */
const BLOCKS = "article :is(p, li, td, th)[data-src]";
/** Inline styles that are nothing on the page when they hold nothing. */
const STYLES: ReadonlySet<string> = new Set(["EM", "STRONG", "CODE"]);
const EMPTY_ATTR = "data-dev-empty";

/**
 * True when `el` shows nothing: no text but white space (or none at all, with
 * `spaceCounts`: a space between two words is something), and empty \em,
 * \strong and \code at any depth. Caret holders (zero-width spaces) are nothing.
 */
export const showsNothing = (el: Element, spaceCounts = false): boolean => [...el.childNodes].every((n) => {
  if (n.nodeType === Node.TEXT_NODE) {
    const text = (n.textContent ?? "").replaceAll("\u200B", "");
    return (spaceCounts ? text : text.trim()) === "";
  }
  return n.nodeType === Node.COMMENT_NODE || (n instanceof Element && STYLES.has(n.tagName) && showsNothing(n, spaceCounts));
});

/** Mark (or unmark) each block in `blocks` that shows nothing. */
const markEmpty = (blocks: Iterable<Element>): void => {
  for (const block of blocks) block.toggleAttribute(EMPTY_ATTR, showsNothing(block));
};

/** The blocks a change touched: the one around its target, and any it added (a rebuilt article brings its own). */
const blocksOf = (r: MutationRecord): Element[] => {
  const at = r.target instanceof Element ? r.target : r.target.parentElement;
  const around = at?.closest(BLOCKS) ?? null;
  const added = [...r.addedNodes].filter((n): n is Element => n instanceof Element)
    .flatMap((el) => [...(el.matches(BLOCKS) ? [el] : []), ...el.querySelectorAll(BLOCKS)]);
  return around === null ? added : [around, ...added];
};

/** Keep the marks right as the page changes: a rebuild swapping the article, an edit typing into a block. */
const watchEmpty = (): void => {
  markEmpty(document.querySelectorAll(BLOCKS));
  const dirty = new Set<Element>();
  let queued = false;
  new MutationObserver((records) => {
    for (const r of records) for (const block of blocksOf(r)) dirty.add(block);
    if (queued || dirty.size === 0) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      markEmpty(dirty);
      dirty.clear();
    });
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
};

export const initEmptyConstructs = (remove: (block: Block) => Promise<void>): void => {
  takeBack = remove;
  watchEmpty();
  addStyles(`
/* An empty construct, on the dev page only: a dashed placeholder with its name, never a gap that looks like nothing. */
article :is(p, li, td, th)[data-src][data-dev-empty]:not(.dev-text-editing, .dev-inserting),
article pre[data-src] > code:empty,
article .katex-display .katex-html:empty {
  display: block; min-block-size: 1lh; min-inline-size: 3em;
  outline: 1px dashed color-mix(in srgb, currentColor 35%, transparent); outline-offset: -1px; border-radius: 3px;
}
article li[data-src][data-dev-empty]:not(.dev-text-editing, .dev-inserting) { display: list-item; }
article :is(td, th)[data-src][data-dev-empty] { display: table-cell; }
article :is(p, li)[data-src][data-dev-empty]:not(.dev-text-editing, .dev-inserting)::before,
article pre[data-src] > code:empty::before,
article .katex-display .katex-html:empty::before {
  padding-inline: 0.4em; font: italic 0.8125rem/1lh system-ui, sans-serif; color: var(--muted-color, #555);
}
article p[data-src][data-dev-empty]:not(.dev-text-editing, .dev-inserting)::before { content: "Empty paragraph"; }
article li[data-src][data-dev-empty]:not(.dev-text-editing, .dev-inserting)::before { content: "Empty item"; }
article pre[data-src] > code:empty::before { content: "Empty code block"; }
article .katex-display .katex-html:empty::before { content: "Empty formula"; }
`);
  onEdited(start);
  if (load() !== null || loadEdited().length > 0) start();
};
