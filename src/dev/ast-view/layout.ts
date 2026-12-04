/**
 * The AST as xyflow nodes and edges, laid out as a tidy tree that grows to the
 * right (d3-hierarchy's Reingold–Tilford layout): depth along x, siblings down
 * y, so it reads like an outline beside the document.
 */
import type { Edge, Node } from "@xyflow/svelte";
import { hierarchy, tree } from "d3-hierarchy";
import type { ViewNode } from "../../build/prose/view";

export const CARD_WIDTH = 208;
export const CARD_HEIGHT = 30;
const ROW_GAP = 6;
const DEPTH_GAP = 48;

export interface CardData extends Record<string, unknown> {
  readonly view: ViewNode;
  /** Inline children left out of the drawing (shown as a count on the card). */
  readonly hiddenInline: number;
}

export type CardNode = Node<CardData, "card">;

/** The children to draw: all of them, or only those that are not inline content. */
const shown = (node: ViewNode, showInline: boolean): readonly ViewNode[] =>
  showInline ? node.children : node.children.filter((c) => c.role !== "inline");

export const layout = (root: ViewNode, showInline: boolean): { nodes: CardNode[]; edges: Edge[] } => {
  const tidy = tree<ViewNode>().nodeSize([CARD_HEIGHT + ROW_GAP, CARD_WIDTH + DEPTH_GAP]);
  const laid = tidy(hierarchy(root, (n) => shown(n, showInline)));
  const nodes = laid.descendants().map((d): CardNode => ({
    id: d.data.id,
    type: "card",
    position: { x: d.y, y: d.x },
    data: { view: d.data, hiddenInline: d.data.children.length - shown(d.data, showInline).length },
    // Only what the editor may move can be picked up.
    draggable: d.data.movable,
    connectable: false,
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
  }));
  const edges = laid.links().map((l): Edge => ({
    id: `${l.source.data.id}>${l.target.data.id}`,
    source: l.source.data.id,
    target: l.target.data.id,
    type: "smoothstep",
    selectable: false,
  }));
  return { nodes, edges };
};

/** The node whose bytes are exactly `start`-`end`, else the smallest that contains them. */
export const nodeForBytes = (root: ViewNode, start: number, end: number): ViewNode | null => {
  let best: ViewNode | null = null;
  const visit = (n: ViewNode): void => {
    if (n.bytes.start > start || n.bytes.end < end) return;
    if (best === null || n.bytes.end - n.bytes.start <= best.bytes.end - best.bytes.start) best = n;
    for (const c of n.children) visit(c);
  };
  visit(root);
  return best;
};

/**
 * Where a card dropped on `over` goes: into it when it is an empty container,
 * else before or after it, by which half of it the card's centre is on. (A
 * container whose children are only hidden is a sibling target, like any card.)
 */
export const dropPlace = (over: CardNode, droppedCentreY: number): { readonly targetId: string; readonly index: number } | null => {
  const view = over.data.view;
  if (view.contains !== null && view.children.length === 0) return { targetId: view.id, index: 0 };
  const dot = view.id.lastIndexOf(".");
  if (dot === -1) return null;
  const index = Number(view.id.slice(dot + 1));
  const below = droppedCentreY > over.position.y + CARD_HEIGHT / 2;
  return { targetId: view.id.slice(0, dot), index: below ? index + 1 : index };
};

/** The ids from the root down to `id` (inclusive). */
export const pathTo = (id: string): string[] => id.split(".").map((_, i, parts) => parts.slice(0, i + 1).join("."));
