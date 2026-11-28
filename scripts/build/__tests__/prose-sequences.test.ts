/**
 * Random sequences of every AST editor operation (move, remove, insert, wrap,
 * unwrap) on random documents, each step checked against the same operation
 * on a model: the editor refuses exactly what the model forbids, and after
 * every accepted step the source re-parses to the model's tree, fits the
 * schema, and keeps every leaf exactly once. Insert then remove, and wrap
 * then unwrap, restore the bytes.
 *
 * Shared generators and the test reader: ./prose-model.ts. FUZZ_RUNS raises
 * the run count; the seed is fixed.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import type { AstNode } from "../prose/ast";
import { insert, move, remove, unwrap, wrap, type EditResult } from "../prose/editor";
import { ruleOf, violations } from "../prose/schema";
import {
  allowsHere, allUids, clone, docArb, findModel, idsByUid, legal, moveModel, parse, printDoc, RUNS, SCHEMA, SEED, treeIndex, type Model,
} from "./prose-model";

// --- the model's side of each operation -------------------------------------

interface Doc {
  root: Model;
  readonly seps: readonly string[];
}

type Op =
  | { readonly op: "move"; readonly uid: number; readonly target: number; readonly index: number }
  | { readonly op: "remove"; readonly uid: number }
  | { readonly op: "insert"; readonly target: number; readonly index: number; readonly kind: "p" | "li" | "hr" }
  | { readonly op: "wrap"; readonly parent: number; readonly from: number; readonly to: number; readonly kind: "blockquote" | "p" }
  | { readonly op: "unwrap"; readonly uid: number };

const flowOf = (m: Model | undefined): string | undefined => (m === undefined ? undefined : ruleOf(SCHEMA, m.kind).flow);
const isFixtureKind = (kind: string): boolean => !ruleOf(SCHEMA, kind).movable && ruleOf(SCHEMA, kind).flow === "none";

/** A block between two inline nodes would split a line of text. */
const splits = (kind: string, siblings: readonly Model[], at: number): boolean =>
  ruleOf(SCHEMA, kind).flow === "block" && flowOf(siblings[at - 1]) === "inline" && flowOf(siblings[at]) === "inline";

const isLegal = (root: Model, op: Op): boolean => {
  switch (op.op) {
    case "move": {
      return legal(root, op.uid, op.target, op.index);
    }
    case "remove": {
      const found = findModel(root, op.uid);
      return found?.parent != null && ruleOf(SCHEMA, found.node.kind).movable;
    }
    case "insert": {
      const target = findModel(root, op.target)?.node;
      return target !== undefined && ruleOf(SCHEMA, target.kind).contains !== null && allowsHere(target.kind, op.kind)
        && op.index >= 0 && op.index <= target.children.length && !splits(op.kind, target.children, op.index);
    }
    case "wrap": {
      const parent = findModel(root, op.parent)?.node;
      if (parent === undefined || op.from < 0 || op.to > parent.children.length || op.from >= op.to) return false;
      const run = parent.children.slice(op.from, op.to);
      const others = parent.children.filter((c) => !run.includes(c));
      return allowsHere(parent.kind, op.kind) && run.every((c) => !isFixtureKind(c.kind) && allowsHere(op.kind, c.kind))
        && !splits(op.kind, others, op.from);
    }
    case "unwrap": {
      const found = findModel(root, op.uid);
      if (found?.parent == null) return false;
      const rule = ruleOf(SCHEMA, found.node.kind);
      return rule.movable && rule.contains !== null && found.node.children.length > 0
        && found.node.children.every((c) => allowsHere(found.parent!.kind, c.kind));
    }
  }
};

/** Two text runs side by side read back as one; the model merges them the same way. */
const mergeText = (m: Model): void => {
  const merged: Model[] = [];
  for (const c of m.children) {
    mergeText(c);
    const last = merged.at(-1);
    if (c.kind === "#text" && last?.kind === "#text") merged[merged.length - 1] = { ...last, text: `${last.text} ${c.text}` };
    else merged.push(c);
  }
  m.children = merged;
};

const applyModel = (root: Model, op: Op, fresh: () => number): Model => {
  if (op.op === "move") return withMerged(moveModel(root, op.uid, op.target, op.index));
  const next = clone(root);
  switch (op.op) {
    case "remove": {
      const { node, parent } = findModel(next, op.uid)!;
      parent!.children.splice(parent!.children.indexOf(node), 1);
      break;
    }
    case "insert": {
      const target = findModel(next, op.target)!.node;
      const uid = fresh();
      const children = op.kind === "hr" ? [] : [{ uid: fresh(), kind: "#text", text: `n${uid}`, children: [] }];
      target.children.splice(op.index, 0, { uid, kind: op.kind, children });
      break;
    }
    case "wrap": {
      const parent = findModel(next, op.parent)!.node;
      const run = parent.children.slice(op.from, op.to);
      parent.children.splice(op.from, op.to - op.from, { uid: fresh(), kind: op.kind, children: run });
      break;
    }
    case "unwrap": {
      const { node, parent } = findModel(next, op.uid)!;
      parent!.children.splice(parent!.children.indexOf(node), 1, ...node.children);
      break;
    }
  }
  return withMerged(next);
};

const withMerged = (m: Model): Model => {
  mergeText(m);
  return m;
};

/** The source an inserted node is written as. */
const insertText = (kind: string, root: Model, uid: number): string => (kind === "hr" ? String.raw`\hr` : `\\${kind}{n${uid}}`);

// --- the editor's side -------------------------------------------------------

const applyEditor = (doc: Doc, src: string, ast: AstNode, op: Op, nextUid: number): EditResult => {
  const ids = idsByUid(doc.root, ast);
  const id = (uid: number): string => ids.get(uid) ?? "missing";
  switch (op.op) {
    case "move": {
      return move(SCHEMA, ast, src, id(op.uid), id(op.target), treeIndex(doc.root, op.target, op.index));
    }
    case "remove": {
      return remove(SCHEMA, ast, src, id(op.uid));
    }
    case "insert": {
      return insert(SCHEMA, ast, src, id(op.target), treeIndex(doc.root, op.target, op.index), op.kind, insertText(op.kind, doc.root, nextUid));
    }
    case "wrap": {
      const offset = op.parent === doc.root.uid ? 1 : 0;
      return wrap(SCHEMA, ast, src, id(op.parent), op.from + offset, op.to + offset, op.kind);
    }
    case "unwrap": {
      return unwrap(SCHEMA, ast, src, id(op.uid));
    }
  }
};

// --- comparing ---------------------------------------------------------------

/** Kinds and leaf texts, whitespace collapsed (moved and wrapped blocks are re-indented on purpose). */
const treeShape = (ast: AstNode, src: string): unknown =>
  ast.children.length === 0 && ast.body === null
    ? (ast.kind === "#text" || ast.kind === "#math-inline" ? src.slice(ast.range.start, ast.range.end).replaceAll(/\s+/g, " ") : ast.kind)
    : [ast.kind, ast.children.map((c) => treeShape(c, src))];
const modelShape = (m: Model): unknown =>
  m.text === undefined
    ? (m.children.length === 0 && ruleOf(SCHEMA, m.kind).contains === null ? m.kind : [m.kind, m.children.map(modelShape)])
    : m.text;
const docShape = (root: Model): unknown => ["#root", ["title", ...root.children.map(modelShape)]];

const tokens = (src: string): string[] => src.match(/#\{[^}]*\}|\w+/g) ?? [];
const leafTokens = (m: Model): string[] => (m.text === undefined ? m.children.flatMap(leafTokens) : m.text.split(" "));

// --- choosing operations -----------------------------------------------------

/** Every operation the model allows on `root`, bounded so a step stays cheap. */
const legalOps = (root: Model): Op[] => {
  const uids = allUids(root);
  const nodes = uids.map((uid) => findModel(root, uid)!.node);
  const candidates: Op[] = [];
  for (const m of nodes) {
    candidates.push({ op: "remove", uid: m.uid }, { op: "unwrap", uid: m.uid });
    for (let index = 0; index <= m.children.length; index += 1) {
      for (const kind of ["p", "li", "hr"] as const) candidates.push({ op: "insert", target: m.uid, index, kind });
      for (const other of nodes) candidates.push({ op: "move", uid: other.uid, target: m.uid, index });
    }
    for (let from = 0; from < m.children.length; from += 1) {
      for (let to = from + 1; to <= Math.min(m.children.length, from + 3); to += 1) {
        for (const kind of ["blockquote", "p"] as const) candidates.push({ op: "wrap", parent: m.uid, from, to, kind });
      }
    }
  }
  return candidates.filter((op) => isLegal(root, op) && !(op.op === "remove" && op.uid === root.uid));
};

const anyOp = (root: Model, pick: number): Op => {
  const uids = allUids(root);
  const u = (k: number): number => uids[k % uids.length]!;
  const kinds = ["move", "remove", "insert", "wrap", "unwrap"] as const;
  switch (kinds[pick % 5]!) {
    case "move": { return { op: "move", uid: u(pick >> 3), target: u(pick >> 7), index: (pick >> 11) % 5 }; }
    case "remove": { return { op: "remove", uid: u(pick >> 3) }; }
    case "insert": { return { op: "insert", target: u(pick >> 3), index: (pick >> 7) % 5, kind: (["p", "li", "hr"] as const)[(pick >> 11) % 3]! }; }
    case "wrap": { return { op: "wrap", parent: u(pick >> 3), from: (pick >> 7) % 3, to: 1 + ((pick >> 9) % 4), kind: (pick >> 11) % 2 === 0 ? "blockquote" : "p" }; }
    case "unwrap": { return { op: "unwrap", uid: u(pick >> 3) }; }
  }
};

// --- layout ------------------------------------------------------------------

const lineBefore = (src: string, offset: number): string => src.slice(src.lastIndexOf("\n", offset - 1) + 1, offset);

/** A block wrapper puts its first child on a line of its own, one level deeper than itself. */
const checkWrapLayout = (src: string, edited: AstNode, after: Model, op: Extract<Op, { op: "wrap" }>): void => {
  const parentId = idsByUid(after, edited).get(op.parent);
  if (parentId === undefined) return;
  let parent: AstNode | undefined = edited;
  for (const step of parentId.split(".").slice(1)) parent = parent?.children[Number(step)];
  const wrapper = parent?.children[op.from + (op.parent === after.uid ? 1 : 0)];
  const first = wrapper?.children[0];
  if (wrapper === undefined || first === undefined) return;
  const own = lineBefore(src, wrapper.range.start);
  if (!/^[ \t]*$/.test(own)) return;
  assert.equal(lineBefore(src, first.range.start), `${own}  `, `${JSON.stringify(op)}: the wrapped block's content sits on its own line, indented one level`);
};

// --- properties --------------------------------------------------------------

/** Run one step on both sides; return the new document, or null when the step was (rightly) refused. */
const step = (doc: Doc, src: string, op: Op, fresh: () => number): { doc: Doc; src: string } | null => {
  const ast = parse(src);
  const nextUid = fresh();
  const result = applyEditor(doc, src, ast, op, nextUid);
  const allowed = op.op !== "remove" || op.uid !== doc.root.uid ? isLegal(doc.root, op) : false;
  assert.equal(result.ok, allowed, `${JSON.stringify(op)}: editor ${result.ok ? "allowed" : `refused (${result.ok ? "" : result.reason})`}, model ${allowed ? "allows" : "forbids"}`);
  if (!result.ok) {
    return null;
  }
  let uidUsed = false;
  const root = applyModel(doc.root, op, () => {
    if (!uidUsed) { uidUsed = true; return nextUid; }
    return fresh();
  });
  const edited = parse(result.source);
  assert.deepEqual(treeShape(edited, result.source), docShape(root), `${JSON.stringify(op)}: re-parse equals the model`);
  assert.deepEqual(violations(SCHEMA, edited), [], `${JSON.stringify(op)}: the result fits the schema`);
  if (op.op === "wrap" && ruleOf(SCHEMA, op.kind).flow === "block") checkWrapLayout(result.source, edited, root, op);
  const counts = new Map<string, number>();
  for (const t of tokens(result.source)) counts.set(t, (counts.get(t) ?? 0) + 1);
  for (const t of leafTokens(root)) assert.equal(counts.get(t), 1, `${JSON.stringify(op)}: ${t} kept once`);
  return { doc: { root, seps: doc.seps }, src: result.source };
};

const runSequence = (start: Doc, picks: readonly number[]): void => {
  let counter = Math.max(...allUids(start.root)) + 1000;
  const fresh = (): number => (counter += 1);
  let doc: Doc = { root: clone(start.root), seps: start.seps };
  let src = printDoc(doc);
  for (const pick of picks) {
    const legalNow = legalOps(doc.root);
    // Mostly a legal operation (so sequences get long), sometimes any at all (so refusals are checked).
    const op = pick % 4 !== 0 && legalNow.length > 0 ? legalNow[(pick >> 2) % legalNow.length]! : anyOp(doc.root, pick >> 2);
    const next = step(doc, src, op, fresh);
    if (next !== null) ({ doc, src } = next);
  }
};

test("random sequences of every operation keep the source and the model in step", () => {
  fc.assert(fc.property(docArb, fc.array(fc.nat(), { minLength: 1, maxLength: 8 }), (doc, picks) => runSequence(doc, picks)),
    { seed: SEED, numRuns: RUNS });
});

test("inserting a node and removing it again restores the bytes", () => {
  fc.assert(fc.property(docArb, fc.nat(), (doc, pick) => {
    const ops = legalOps(doc.root).filter((op) => op.op === "insert");
    if (ops.length === 0) return;
    const op = ops[pick % ops.length] as Extract<Op, { op: "insert" }>;
    const src = printDoc(doc);
    const ast = parse(src);
    const added = applyEditor(doc, src, ast, op, 1_000_000);
    assert.ok(added.ok);
    const after = parse(added.source);
    const targetId = idsByUid(doc.root, ast).get(op.target)!;
    const newId = `${targetId}.${treeIndex(doc.root, op.target, op.index)}`;
    const removed = remove(SCHEMA, after, added.source, newId);
    assert.ok(removed.ok && removed.source === src, `${JSON.stringify(op)}: insert then remove`);
  }), { seed: SEED, numRuns: RUNS });
});

test("wrapping a run and unwrapping it again restores the bytes", () => {
  fc.assert(fc.property(docArb, fc.nat(), (doc, pick) => {
    const ops = legalOps(doc.root).filter((op) => op.op === "wrap");
    if (ops.length === 0) return;
    const op = ops[pick % ops.length] as Extract<Op, { op: "wrap" }>;
    const src = printDoc(doc);
    const ast = parse(src);
    const wrapped = applyEditor(doc, src, ast, op, 0);
    assert.ok(wrapped.ok);
    const after = parse(wrapped.source);
    const parentId = idsByUid(doc.root, ast).get(op.parent)!;
    const offset = op.parent === doc.root.uid ? 1 : 0;
    const back = unwrap(SCHEMA, after, wrapped.source, `${parentId}.${op.from + offset}`);
    assert.ok(back.ok && back.source === src, `${JSON.stringify(op)}: wrap then unwrap`);
  }), { seed: SEED, numRuns: RUNS });
});

/** Every insert (of each kind, at each place) and every wrap (of each run, in each kind) on `root`. */
const everyInsertAndWrap = (root: Model): Op[] =>
  allUids(root).flatMap((uid) => {
    const size = findModel(root, uid)!.node.children.length;
    const places = Array.from({ length: size + 1 }, (_, index) => index);
    const inserts = places.flatMap((index) => (["p", "li", "hr"] as const).map((kind): Op => ({ op: "insert", target: uid, index, kind })));
    const runs = places.flatMap((from) => places.filter((to) => to > from).map((to) => [from, to] as const));
    const wraps = runs.flatMap(([from, to]) => (["blockquote", "p"] as const).map((kind): Op => ({ op: "wrap", parent: uid, from, to, kind })));
    return [...inserts, ...wraps];
  });

test("on small documents, every insert and wrap is accepted exactly when the model allows it", () => {
  const small = fc.sample(docArb.filter((d) => allUids(d.root).length <= 16), { seed: SEED, numRuns: 60 });
  let checked = 0;
  let splitting = 0;
  for (const doc of small) {
    const src = printDoc(doc);
    const ast = parse(src);
    for (const op of everyInsertAndWrap(doc.root)) {
      if (op.op === "insert" && splits(op.kind, findModel(doc.root, op.target)!.node.children, op.index)) splitting += 1;
      assert.equal(applyEditor(doc, src, ast, op, 999_999).ok, isLegal(doc.root, op), JSON.stringify(op));
      checked += 1;
    }
  }
  assert.ok(checked > 1000, `checked ${checked} operations`);
  // The sample must reach the rule against splitting a line of text, or it checks nothing about it.
  assert.ok(splitting > 20, `${splitting} inserts would split a line of text`);
});
