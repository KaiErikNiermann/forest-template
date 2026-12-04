/*
 * Block moves applied on the page before the server has them (TASK-1.9).
 *
 * The page keeps the AST view it last had from the server (the base: its
 * digest is what a write names) and a local copy of it that pending moves
 * have rearranged. Node ids and byte ranges stay the base's while moves are
 * pending, since nothing has been written: the page's data-src spans still
 * name the base file, so every lookup keeps working.
 *
 * A place is named by an anchor, the container and the sibling it goes
 * before, rather than by an index: an anchor means the same place however
 * the other pending moves rearranged the container, and turns into the
 * server's index (`move` counts children of the base, the moved node
 * included) only when the move is written. A burst of moves of one node
 * therefore writes as one move, base position to final anchor.
 *
 * When a write lands, the server answers with the new view; it has the shape
 * of the local tree as the write left it, so pairing the two node by node
 * (pairTrees) gives every element its new span (remapRange) and every node
 * its new id, without a reload.
 */

import type { Range } from "../../build/prose/ast";
import type { ViewFile, ViewNode } from "../../build/prose/view";

/** A place: in container `containerId`, before child `beforeId` (null: at the end). Ids are the base view's. */
export interface Anchor {
  readonly containerId: string;
  readonly beforeId: string | null;
}

/** A place as the server's move takes it: child `index` of `targetId` in the base view. */
export interface IndexTarget {
  readonly targetId: string;
  readonly index: number;
}

export interface LocalNode {
  readonly base: ViewNode;
  parent: LocalNode | null;
  readonly children: LocalNode[];
}

export interface LocalTree {
  readonly base: ViewFile;
  readonly root: LocalNode;
  readonly byId: ReadonlyMap<string, LocalNode>;
}

export const localTree = (base: ViewFile): LocalTree => {
  const byId = new Map<string, LocalNode>();
  const copy = (node: ViewNode, parent: LocalNode | null): LocalNode => {
    const local: LocalNode = { base: node, parent, children: [] };
    byId.set(node.id, local);
    for (const child of node.children) local.children.push(copy(child, local));
    return local;
  };
  return { base, root: copy(base.root, null), byId };
};

/** A base-view place as an anchor. Child `index` counts the base's children, `nodeId` included, as `move` does. */
export const anchorOf = (base: ViewFile, nodeId: string, target: IndexTarget): Anchor | null => {
  const container = findIn(base.root, target.targetId);
  if (container === undefined) return null;
  // Before the moved node itself is where it already was: before its next sibling.
  let at = target.index;
  if (container.children[at]?.id === nodeId) at += 1;
  return { containerId: container.id, beforeId: container.children[at]?.id ?? null };
};

/** An anchor as the server's index into the base view (inverse of anchorOf). */
export const indexOf = (base: ViewFile, anchor: Anchor): IndexTarget | null => {
  const container = findIn(base.root, anchor.containerId);
  if (container === undefined) return null;
  if (anchor.beforeId === null) return { targetId: container.id, index: container.children.length };
  const index = container.children.findIndex((c) => c.id === anchor.beforeId);
  return index === -1 ? null : { targetId: container.id, index };
};

/** Where `nodeId` sits in `tree` now, as an anchor. */
export const anchorNow = (tree: LocalTree, nodeId: string): Anchor | null => {
  const node = tree.byId.get(nodeId);
  const parent = node?.parent;
  if (node === undefined || parent === null || parent === undefined) return null;
  const at = parent.children.indexOf(node);
  return { containerId: parent.base.id, beforeId: parent.children[at + 1]?.base.id ?? null };
};

/** Where `nodeId` sits in the base, as an anchor. */
export const anchorInBase = (base: ViewFile, nodeId: string): Anchor | null => {
  const parentId = nodeId.split(".").slice(0, -1).join(".");
  const parent = findIn(base.root, parentId);
  const at = parent?.children.findIndex((c) => c.id === nodeId) ?? -1;
  return parent === undefined || at === -1 ? null : { containerId: parent.id, beforeId: parent.children[at + 1]?.id ?? null };
};

export const sameAnchor = (a: Anchor | null, b: Anchor | null): boolean =>
  a !== null && b !== null && a.containerId === b.containerId && a.beforeId === b.beforeId;

/**
 * Move `nodeId` to `anchor` in `tree`; false (and nothing changed) when the
 * anchor is not in the tree, its sibling is not in the container, or the
 * container is the node or inside it.
 */
export const moveLocal = (tree: LocalTree, nodeId: string, anchor: Anchor): boolean => {
  const node = tree.byId.get(nodeId);
  const container = tree.byId.get(anchor.containerId);
  if (node?.parent === null || node === undefined || container === undefined) return false;
  for (let up: LocalNode | null = container; up !== null; up = up.parent) if (up === node) return false;
  const before = anchor.beforeId === null ? null : tree.byId.get(anchor.beforeId);
  if (before !== null && (before === undefined || before.parent !== container || before === node)) return false;
  const from = node.parent;
  from.children.splice(from.children.indexOf(node), 1);
  container.children.splice(before === null ? container.children.length : container.children.indexOf(before), 0, node);
  node.parent = container;
  return true;
};

/** The node's siblings in `tree` other than itself: what a place before or after is drawn against. */
export const othersIn = (tree: LocalTree, containerId: string, nodeId: string): readonly LocalNode[] =>
  (tree.byId.get(containerId)?.children ?? []).filter((c) => c.base.id !== nodeId);

const findIn = (root: ViewNode, id: string): ViewNode | undefined => {
  let node: ViewNode | undefined = root;
  for (const step of id.split(".").slice(1)) node = node?.children[Number(step)];
  return node;
};

const key = (r: Range): string => `${r.start}-${r.end}`;

export interface Pairing {
  /** Base range (as `start-end`) to its range in the fresh view. */
  readonly ranges: ReadonlyMap<string, { readonly from: Range; readonly to: Range }>;
  /** Base node id to the fresh view's id for the same node. */
  readonly ids: ReadonlyMap<string, string>;
}

/**
 * Each node of `tree` paired with its node in `fresh` (the file after the
 * write), by walking both in step; null when their shapes differ (the write
 * was not the pending moves, so nothing can be trusted).
 */
export const pairTrees = (tree: LocalTree, fresh: ViewFile): Pairing | null => {
  const ranges = new Map<string, { readonly from: Range; readonly to: Range }>();
  const ids = new Map<string, string>();
  const walk = (local: LocalNode, now: ViewNode): boolean => {
    if (local.base.kind !== now.kind || local.children.length !== now.children.length) return false;
    ranges.set(key(local.base.bytes), { from: local.base.bytes, to: now.bytes });
    ids.set(local.base.id, now.id);
    return local.children.every((c, i) => walk(c, now.children[i]!));
  };
  return walk(tree.root, fresh.root) ? { ranges, ids } : null;
};

/**
 * A span of the base file in the fresh one. A node's own span maps exactly;
 * a span inside a node (an element no view node names) moves with the
 * deepest node that holds it, if that node kept its length (a move into a
 * deeper container re-indents it, and then the inside cannot be placed).
 */
export const remapRange = (range: Range, pairs: Pairing["ranges"]): Range | null => {
  const exact = pairs.get(key(range));
  if (exact !== undefined) return exact.to;
  let holder: { readonly from: Range; readonly to: Range } | undefined;
  for (const pair of pairs.values()) {
    if (pair.from.start > range.start || pair.from.end < range.end) continue;
    if (holder === undefined || pair.from.end - pair.from.start < holder.from.end - holder.from.start) holder = pair;
  }
  if (holder === undefined || holder.to.end - holder.to.start !== holder.from.end - holder.from.start) return null;
  const shift = holder.to.start - holder.from.start;
  return { start: range.start + shift, end: range.end + shift };
};
