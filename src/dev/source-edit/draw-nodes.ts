/**
 * Drawing a just-inserted block on the page from the write's answer, so it can
 * be typed into before the rebuild (TASK-1.33.2). The \ menu inserts templates
 * (an empty paragraph, a list with one empty item): their elements are plain
 * HTML of the node kinds' own names, so the page can draw them itself and give
 * them spans with respan.ts. Anything else (a figure, a transclusion, a block
 * with text in it already) is left to the rebuild.
 */

import type { SpanEdit } from "../../build/source-span";
import type { ViewFile, ViewNode } from "../../build/prose/view";
import { markMade } from "./respan";
import { findById } from "./views";

/** The kinds drawn here: each is the element of its name, empty but for its children of these kinds. */
const DRAWN: ReadonlySet<string> = new Set(["p", "ul", "ol", "li"]);

/** The node right after `id` among its siblings in `view`. */
const nextSibling = (view: ViewFile, id: string): ViewNode | undefined => {
  const steps = id.split(".");
  return findById(view, [...steps.slice(0, -1), String(Number(steps.at(-1)) + 1)].join("."));
};

/** `node`'s element and its children's, marked as made; null when one is not of a kind drawn here. */
const draw = (node: ViewNode): HTMLElement | null => {
  if (!DRAWN.has(node.kind)) return null;
  const el = document.createElement(node.kind);
  markMade(el);
  for (const child of node.children) {
    if (child.kind === "#text") {
      if (child.excerpt.trim() !== "") return null;
      continue;
    }
    const drawn = draw(child);
    if (drawn === null) return null;
    el.append(drawn);
  }
  return el;
};

/**
 * Draw the block an insertion after `afterId` wrote, right after `afterEl`, when
 * it is the node after it in `view` and lies within the written bytes; returns
 * it, or null with the page unchanged. The caller then gives it its spans
 * (respan.ts respan).
 */
export const drawInsertedAfter = (view: ViewFile, edit: SpanEdit, afterId: string, afterEl: HTMLElement): HTMLElement | null => {
  const node = nextSibling(view, afterId);
  if (node === undefined || node.bytes.start < edit.start || node.bytes.end > edit.newEnd) return null;
  const el = draw(node);
  if (el === null) return null;
  afterEl.after(el);
  return el;
};
