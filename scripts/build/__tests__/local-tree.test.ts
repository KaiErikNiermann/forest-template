/**
 * Block moves applied on the page before the server has them
 * (scripts/dev/source-edit/local-tree.ts): anchors and indexes are inverses,
 * and a burst of local moves of one node, written as the single move from
 * its base place to its last anchor, gives a file (on forester's own parse)
 * whose tree has the local tree's shape, so every page span can be remapped.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { walk, type AstNode } from "../prose/ast";
import { move } from "../prose/editor";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { toView, type ViewFile } from "../prose/view";
import {
  anchorInBase, anchorNow, anchorOf, indexOf, localTree, moveLocal, pairTrees, remapRange, sameAnchor, type Anchor,
} from "../../dev/source-edit/local-tree";
import { hasForester, parseWithForester } from "./forester-syntax";

const TREE = String.raw`\title{T}
\import{base-macros}

\p{Opening paragraph with #{x^2}.}

\ol{
  \li{one}
  \li{two}
  \li{three}
}

\ul{
  \li{outer item}
  \li{
    \p{item with a paragraph}
    \ul{
      \li{nested a}
      \li{nested b}
    }
  }
}

\blockquote{
  \p{Quoted paragraph.}
}

\p{Middle paragraph.}

\p{Closing paragraph.}
`;

const parse = (src: string): AstNode => parseWithForester(S, [src], "local-tree")[0]!;
const viewOf = (src: string): ViewFile => toView(S, parse(src), src, "t.tree", "digest");

/** Every place `id` may go in the base, as the server's ast-targets offers them. */
const legal = (root: AstNode, src: string, base: ViewFile, id: string): Anchor[] => {
  const out: Anchor[] = [];
  walk(root, (target) => {
    if (target.body === null) return;
    for (let index = 0; index <= target.children.length; index += 1) {
      const result = move(S, root, src, id, target.id, index);
      if (!result.ok || result.splices.length === 0) continue;
      const anchor = anchorOf(base, id, { targetId: target.id, index });
      if (anchor !== null) out.push(anchor);
    }
  });
  return out;
};

const movableIds = (base: ViewFile): string[] => {
  const ids: string[] = [];
  const visit = (n: typeof base.root): void => {
    if (n.movable && (n.role === "block" || n.role === "item")) ids.push(n.id);
    for (const c of n.children) visit(c);
  };
  visit(base.root);
  return ids;
};

test("an anchor and the server's index are inverses on every legal place", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const base = toView(S, root, TREE, "t.tree", "d");
  for (const id of movableIds(base)) {
    for (const anchor of legal(root, TREE, base, id)) {
      const target = indexOf(base, anchor);
      assert.ok(target, `${id}: ${JSON.stringify(anchor)} has an index`);
      assert.ok(sameAnchor(anchorOf(base, id, target), anchor), `${id}: round trip of ${JSON.stringify(anchor)}`);
    }
  }
});

test("a local move does not go into itself, nor before a node of another container", { skip: !hasForester }, () => {
  const base = viewOf(TREE);
  const tree = localTree(base);
  const ul = base.root.children.find((c) => c.kind === "ul")!;
  const item = ul.children[1]!;
  assert.equal(moveLocal(tree, item.id, { containerId: item.children[1]!.id, beforeId: null }), false, "into its own nested list");
  assert.equal(moveLocal(tree, item.id, { containerId: ul.id, beforeId: base.root.children[3]!.id }), false, "before a node outside the container");
  assert.ok(sameAnchor(anchorNow(tree, item.id), anchorInBase(base, item.id)), "nothing changed");
});

test("a burst of local moves of one node writes as one move whose file has the local tree's shape", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const base = toView(S, root, TREE, "t.tree", "d");
  const ids = movableIds(base);
  const runs = Number(process.env["LOCAL_TREE_RUNS"] ?? 40);
  fc.assert(fc.property(fc.integer({ min: 0, max: ids.length - 1 }), fc.array(fc.nat(), { minLength: 1, maxLength: 6 }), (which, picks) => {
    const id = ids[which]!;
    const home = anchorInBase(base, id)!;
    // The places a lifted block is offered: the base's, plus where it started.
    const places = [...legal(root, TREE, base, id), home];
    const tree = localTree(base);
    for (const pick of picks) {
      const choices = places.filter((p) => !sameAnchor(p, anchorNow(tree, id)));
      if (choices.length === 0) return;
      assert.ok(moveLocal(tree, id, choices[pick % choices.length]!));
    }
    const final = anchorNow(tree, id)!;
    // Back home: nothing to write.
    if (sameAnchor(final, home)) return;
    const target = indexOf(base, final)!;
    const result = move(S, root, TREE, id, target.targetId, target.index);
    assert.ok(result.ok, `${id} → ${JSON.stringify(final)}: ${result.ok ? "" : result.reason}`);
    const fresh = viewOf(result.source);
    const pairing = pairTrees(tree, fresh);
    assert.ok(pairing, `${id} → ${JSON.stringify(final)}: the file has the local tree's shape`);
    // Every node's text is where its remapped span says (indentation aside, for
    // the moved one), except the containers the move took the node out of or
    // put it into, whose text changed by the move itself.
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const before = enc.encode(TREE);
    const after = enc.encode(result.source);
    const pairs = pairing.ranges;
    const was = tree.byId.get(id)!.base.bytes;
    const now = pairs.get(`${was.start}-${was.end}`)!.to;
    const holds = (outer: { start: number; end: number }, inner: { start: number; end: number }): boolean =>
      outer.start <= inner.start && inner.end <= outer.end && (outer.end - outer.start) > (inner.end - inner.start);
    for (const pair of pairs.values()) {
      assert.deepEqual(remapRange(pair.from, pairs), pair.to);
      if (holds(pair.from, was) || holds(pair.to, now)) continue;
      const textWas = dec.decode(before.subarray(pair.from.start, pair.from.end)).replaceAll(/\s+/g, " ");
      const textNow = dec.decode(after.subarray(pair.to.start, pair.to.end)).replaceAll(/\s+/g, " ");
      assert.equal(textNow, textWas);
    }
  }), { numRuns: runs, seed: 20_261_127 });
});
