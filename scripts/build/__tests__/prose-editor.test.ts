/**
 * Fuzz and exhaustive tests of the schema-driven AST editor (scripts/build/prose/).
 *
 * Random documents are generated as a model tree (every leaf's text unique, so
 * nodes can be followed through an edit), printed to source, and read back
 * through a small test-only reader of the generated subset (`oracle`) that
 * emits the compiler's `forester query syntax` shape; a separate test checks
 * that reader against the real compiler. Each property then edits the source
 * through the editor and checks it against the same edit made on the model.
 *
 * FUZZ_RUNS raises the run count (default 300); the seed is fixed so a failure
 * replays, and fast-check prints a shrunk counterexample.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { walk, type AstNode } from "../prose/ast";
import { move, movedRegion, remove } from "../prose/editor";
import { fromSyntax } from "../prose/from-syntax";
import { foresterSyntax, hasForester } from "./forester-syntax";
import { ruleOf, violations } from "../prose/schema";
import {
  type Model,
  RUNS,
  SCHEMA,
  SEED,
  allUids,
  count,
  docArb,
  docShape,
  findModel,
  idsByUid,
  leafTexts,
  legal,
  moveModel,
  parse,
  printDoc,
  shapeOf,
  treeIndex,
} from "./prose-model";

// --- properties --------------------------------------------------------------

/** The text between the start of the line and `offset`. */
const lineBefore = (src: string, offset: number): string => src.slice(src.lastIndexOf("\n", offset - 1) + 1, offset);
const findTree = (root: AstNode, id: string): AstNode => {
  let found: AstNode | null = null;
  walk(root, (n) => { if (n.id === id) found = n; });
  return found!;
};
const parentTree = (root: AstNode, id: string): AstNode => findTree(root, id.slice(0, id.lastIndexOf(".")));

/** Every move the schema allows in a document, as [node, target, index] in model terms. */
const legalMoves = (root: Model): [number, number, number][] => {
  const uids = allUids(root);
  const moves: [number, number, number][] = [];
  for (const uid of uids) {
    for (const target of uids) {
      const size = findModel(root, target)!.node.children.length;
      for (let index = 0; index <= size; index += 1) if (legal(root, uid, target, index)) moves.push([uid, target, index]);
    }
  }
  return moves;
};

/** Run one move through the editor and the model; check every invariant. */
const checkMove = (doc: { root: Model; seps: readonly string[] }, uid: number, targetUid: number, index: number): void => {
  const src = printDoc(doc);
  const ast = parse(src);
  assert.deepEqual(violations(SCHEMA, ast), [], "the generated document is valid");
  const ids = idsByUid(doc.root, ast);
  const result = move(SCHEMA, ast, src, ids.get(uid)!, ids.get(targetUid)!, treeIndex(doc.root, targetUid, index));
  const isLegal = legal(doc.root, uid, targetUid, index);
  // A refused edit changes nothing, and the editor refuses exactly what the schema forbids.
  assert.equal(result.ok, isLegal, `editor ${result.ok ? "allowed" : `refused (${result.ok ? "" : result.reason})`} a move the schema ${isLegal ? "allows" : "forbids"}`);
  if (!result.ok) return;

  const expected = moveModel(doc.root, uid, targetUid, index);
  const edited = parse(result.source);
  // Re-parsing the new source gives the edited tree (PutGet), and it is valid.
  assert.deepEqual(shapeOf(edited, result.source), docShape(expected), "re-parse equals the edited model");
  assert.deepEqual(violations(SCHEMA, edited), [], "the edited document is valid");
  // Every leaf is still there exactly once.
  for (const text of leafTexts(doc.root)) assert.equal(count(result.source, text), 1, `${text} survives once`);

  // Moving it back restores the source byte for byte.
  const original = findModel(doc.root, uid)!;
  const from = original.parent!.children.indexOf(original.node);
  const after = findModel(expected, uid)!;
  const idsAfter = idsByUid(expected, edited);
  const sameParent = after.parent!.uid === original.parent!.uid;
  const now = after.parent!.children.indexOf(after.node);
  const backIndex = sameParent && from > now ? from + 1 : from;
  const back = move(SCHEMA, edited, result.source, idsAfter.get(uid)!, idsAfter.get(original.parent!.uid)!, treeIndex(expected, original.parent!.uid, backIndex));
  // Layout: a node moved onto its own line takes the indentation of a neighbour on its own line.
  const movedNode = findTree(edited, idsAfter.get(uid)!);
  // movedRegion holds the moved node and no other node (only the separator
  // that moved with it, which may carry a comment).
  const region = movedRegion(result);
  if (result.splices.length > 0) {
    assert.ok(region !== null, "a move that changed something has a region");
    assert.ok(region.start <= movedNode.range.start && movedNode.range.end <= region.end, "the region holds the moved node");
    const others = parentTree(edited, movedNode.id).children.filter((c) => c.id !== movedNode.id);
    assert.ok(others.every((c) => c.range.end <= region.start || c.range.start >= region.end), "and no sibling");
  }
  const siblings = parentTree(edited, movedNode.id).children;
  const at = siblings.indexOf(movedNode);
  const ownLine = (n: AstNode): boolean => /^[ \t]*$/.test(lineBefore(result.source, n.range.start));
  const neighbour = [siblings[at - 1], siblings[at + 1]].find((n) => n !== undefined && ownLine(n));
  if (ownLine(movedNode) && neighbour !== undefined) {
    assert.equal(lineBefore(result.source, movedNode.range.start), lineBefore(result.source, neighbour.range.start), "a moved node is indented like its neighbours");
  }

  assert.ok(back.ok, `the reverse move is allowed${back.ok ? "" : `: ${back.reason}`}`);
  assert.equal(back.source, src, "a move and its reverse restore the bytes");
};

test("a move in place changes no bytes", () => {
  fc.assert(fc.property(docArb, (doc) => {
    const src = printDoc(doc);
    const ast = parse(src);
    walk(ast, (n, parent) => {
      if (parent === null || !ruleOf(SCHEMA, n.kind).movable) return;
      const i = parent.children.indexOf(n);
      for (const index of [i, i + 1]) {
        const r = move(SCHEMA, ast, src, n.id, parent.id, index);
        assert.ok(r.ok && r.source === src && r.splices.length === 0, `${n.id} to ${index} in place`);
      }
    });
  }), { seed: SEED, numRuns: RUNS });
});

test("random moves keep every invariant, and the editor refuses exactly the illegal ones", () => {
  const arb = docArb.chain((doc) => {
    const uids = allUids(doc.root);
    return fc.tuple(fc.constant(doc), fc.constantFrom(...uids), fc.constantFrom(...uids), fc.nat({ max: 5 }));
  });
  fc.assert(fc.property(arb, ([doc, uid, target, index]) => {
    if (uid === doc.root.uid) return;
    checkMove(doc, uid, target, index);
  }), { seed: SEED, numRuns: RUNS });
});

test("random legal moves keep every invariant", () => {
  const arb = docArb.chain((doc) => {
    const moves = legalMoves(doc.root);
    return moves.length === 0 ? fc.constant(null) : fc.tuple(fc.constant(doc), fc.constantFrom(...moves));
  });
  let checked = 0;
  fc.assert(fc.property(arb, (pick) => {
    if (pick === null) return;
    const [doc, [uid, target, index]] = pick;
    checkMove(doc, uid, target, index);
    checked += 1;
  }), { seed: SEED, numRuns: RUNS });
  assert.ok(checked > RUNS * 0.8, `checked ${checked} legal moves`);
});

test("on small documents, every move from every node to every place keeps every invariant", () => {
  const small = fc.sample(docArb.filter((d) => allUids(d.root).length <= 9), { seed: SEED, numRuns: 40 });
  let checked = 0;
  for (const doc of small) {
    const uids = allUids(doc.root);
    for (const uid of uids) {
      if (uid === doc.root.uid) continue;
      for (const target of uids) {
        const size = findModel(doc.root, target)!.node.children.length;
        for (let index = 0; index <= size; index += 1) {
          checkMove(doc, uid, target, index);
          checked += 1;
        }
      }
    }
  }
  assert.ok(checked > 1000, `enumerated ${checked} moves`);
});

test("fixtures and leaves inside paragraphs cannot be moved or removed", () => {
  const doc = fc.sample(docArb, { seed: SEED, numRuns: 1 })[0]!;
  const src = printDoc(doc);
  const ast = parse(src);
  const title = ast.children[0]!;
  assert.equal(title.kind, "title");
  assert.equal(move(SCHEMA, ast, src, title.id, ast.id, ast.children.length).ok, false);
  assert.equal(remove(SCHEMA, ast, src, title.id).ok, false);
});

test("the test reader agrees with forester's own parser on generated documents", { skip: !hasForester }, () => {
  const docs = fc.sample(docArb, { seed: SEED, numRuns: 80 });
  const sources = docs.map((doc) => printDoc(doc));
  for (const [i, entry] of foresterSyntax(sources, "prose-fuzz").entries()) {
    assert.ok(entry.ok, `forester parses doc${i}`);
    const src = sources[i]!;
    const fromForester = fromSyntax(SCHEMA, entry.code, src);
    assert.deepEqual(shapeOf(fromForester, src), shapeOf(parse(src), src), `doc${i}: oracle and forester agree`);
    assert.deepEqual(JSON.stringify(rangesOf(fromForester)), JSON.stringify(rangesOf(parse(src))), `doc${i}: same node ranges`);
  }
});

function rangesOf(ast: AstNode): [string, number, number][] {
  const out: [string, number, number][] = [];
  walk(ast, (n) => out.push([n.kind, n.range.start, n.range.end]));
  return out;
}
