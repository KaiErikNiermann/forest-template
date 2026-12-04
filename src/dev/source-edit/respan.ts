/**
 * Giving the page's elements their spans after a structural write, without the
 * rebuild (TASK-1.33). A write the dev server answers with its `edit` (the bytes
 * it replaced) and the file's new `view` can be followed on the page itself:
 *
 *   1. `markRegion` notes the elements whose spans lie inside the replaced bytes,
 *      before the page is changed to match the write;
 *   2. the caller changes the page as the write changed the file (splits a
 *      paragraph, nests an item, adds a table row), marking each element it makes
 *      with `markMade`;
 *   3. `respan` shifts the rest of the page's spans past the edit and gives the
 *      marked elements, in document order, the spans of the new view's nodes in
 *      the written bytes, in source order.
 *
 * The rewrites this serves keep the reading order of what they move, so the two
 * orders pair up. When they do not (a different count, an atom whose bytes
 * changed length, a made element of another kind), `respan` says so and the
 * caller falls back to waiting for the rebuild (blocks.ts markStale).
 */

import { formatSourceSpan, type SpanEdit } from "../../build/source-span";
import type { ViewFile, ViewNode } from "../../build/prose/view";
import { shiftPageSpans, spanOf } from "./core";
import { noteEdited } from "./edited";

const MARK = "devRespan";
const MARK_SELECTOR = "[data-dev-respan]";

/** A marked element's node before the write: its kind and byte length. Absent for one the caller made. */
const before = new WeakMap<HTMLElement, { readonly kind: string; readonly length: number }>();
/** The view kinds the marked elements were drawn from: the kinds of the new nodes that pair with them. */
let drawnKinds = new Set<string>();
/**
 * Elements in the replaced bytes whose span names no node of the view (a
 * `[text](url)` link is drawn from source the tree does not make a node of):
 * nothing gives them a span again, and an editor would then refuse their block,
 * so `respan` declines while there are any.
 */
let unmatched = 0;

const nodesIn = (root: ViewNode, start: number, end: number): ViewNode[] => {
  const found: ViewNode[] = [];
  const walk = (n: ViewNode): void => {
    if (n.bytes.end <= start || n.bytes.start >= end) return;
    if (n.bytes.start >= start && n.bytes.end <= end) found.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return found;
};

const byBytes = (nodes: readonly ViewNode[]): Map<string, ViewNode> => new Map(nodes.map((n) => [`${n.bytes.start}-${n.bytes.end}`, n]));

/**
 * Mark the page's elements whose spans lie inside the bytes `edit` replaces, in
 * `oldView` (the file's view before the write). Returns how many were marked.
 */
export const markRegion = (edit: SpanEdit, oldView: ViewFile): number => {
  clearMarks();
  const old = byBytes(nodesIn(oldView.root, edit.start, edit.oldEnd));
  let count = 0;
  for (const el of document.querySelectorAll<HTMLElement>("[data-src]")) {
    const span = spanOf(el);
    if (span?.file !== edit.file || span.start < edit.start || span.end > edit.oldEnd) continue;
    const node = old.get(`${span.start}-${span.end}`);
    if (node === undefined) { unmatched += 1; continue; }
    el.dataset[MARK] = "";
    before.set(el, { kind: node.kind, length: span.end - span.start });
    drawnKinds.add(node.kind);
    count += 1;
  }
  return count;
};

/** Mark an element the caller made to match the write (a paragraph's second half, a new nested list). */
export const markMade = (el: HTMLElement): void => {
  delete el.dataset["src"];
  el.dataset[MARK] = "";
  before.delete(el);
  drawnKinds.add(el.tagName.toLowerCase());
};

/** Unmark everything (after `respan`, or when the caller gives up). */
export const clearMarks = (): void => {
  for (const el of document.querySelectorAll<HTMLElement>(MARK_SELECTOR)) delete el.dataset[MARK];
  drawnKinds = new Set();
  unmatched = 0;
};

/**
 * Shift the page's spans past `edit` and give the marked elements the spans of
 * `view`'s nodes in the written bytes. False, with the marked elements left
 * without spans, when the two do not pair up; the marks are cleared either way.
 */
export const respan = (edit: SpanEdit, view: ViewFile): boolean => {
  const marked = [...document.querySelectorAll<HTMLElement>(MARK_SELECTOR)];
  const nodes = nodesIn(view.root, edit.start, edit.newEnd).filter((n) => drawnKinds.has(n.kind));
  // The marked ones' old spans would be dropped or stretched by the shift: they are set below.
  for (const el of marked) delete el.dataset["src"];
  shiftPageSpans(edit);
  // A split or merge can leave a block empty (Enter at a paragraph's end): judged like any write (empty.ts).
  noteEdited(edit);
  const pairs = unmatched === 0 && marked.length === nodes.length && marked.every((el, i) => {
    const node = nodes[i]!;
    const was = before.get(el);
    if (was === undefined) return el.tagName.toLowerCase() === node.kind;
    // Of the same kind, and an inline atom with its bytes as they were (a container's may be indented anew).
    return was.kind === node.kind && (node.role !== "inline" || was.length === node.bytes.end - node.bytes.start);
  });
  if (pairs) for (const [i, el] of marked.entries()) el.dataset["src"] = formatSourceSpan({ file: edit.file, start: nodes[i]!.bytes.start, end: nodes[i]!.bytes.end });
  clearMarks();
  return pairs;
};

/**
 * Run a structural write's page change under the three steps above: mark the
 * elements `edit` replaces (in `oldView`), let `change` make the page match
 * (it returns false, having changed nothing, when it cannot), then `respan`
 * against `view`. False means the page's spans are stale until the rebuild.
 */
export const followWrite = (edit: SpanEdit, oldView: ViewFile, view: ViewFile, change: () => boolean): boolean => {
  markRegion(edit, oldView);
  if (!change()) { clearMarks(); return false; }
  return respan(edit, view);
};

/** The spans `stashSpans` noted, by element. */
const stashed = new WeakMap<HTMLElement, string>();

/**
 * Before a write that removes `root` from the file while the page keeps it
 * hidden for an undo: note the span of each element in it, since the write's
 * shift drops them. An undo puts the file back exactly as it was before the
 * delete (the server refuses it after any other write), so those spans are the
 * right ones again once the undo's own shift has been applied to the rest of
 * the page: `restoreSpans` sets them, with no view to pair them against (not
 * every element with a span, a link for one, has a node in the view).
 */
export const stashSpans = (root: HTMLElement): void => {
  for (const el of [root, ...root.querySelectorAll<HTMLElement>("[data-src]")]) {
    const span = el.dataset["src"];
    if (span !== undefined) stashed.set(el, span);
  }
};

/** Give the elements in `root` the spans `stashSpans` noted. */
export const restoreSpans = (root: HTMLElement): void => {
  for (const el of [root, ...root.querySelectorAll<HTMLElement>("*")]) {
    const span = stashed.get(el);
    if (span !== undefined) el.dataset["src"] = span;
  }
};
