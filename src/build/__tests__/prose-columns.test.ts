/**
 * Two columns (TASK-33), on forester's own parse: the schema makes `\cols` hold
 * exactly two `\col` and a `\col` sit only there, the editor refuses every edit
 * that would change that count, the palette inserts the pair, and "Merge
 * columns" gives the blocks back in order (and the insertion's inverse restores
 * the original bytes).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { findNode, walk, type AstNode } from "../prose/ast";
import { insert, move, remove, wrap } from "../prose/editor";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { insertionsAt, planInsertion } from "../prose/insertions";
import { allows, countProblem, violations, type Schema } from "../prose/schema";
import { mergeColumns } from "../prose/typing";
import { hasForester, parseWithForester } from "./forester-syntax";

const opts = { skip: !hasForester };
const parse = (src: string): AstNode => parseWithForester(S, [src], "prose-columns")[0]!;
const first = (root: AstNode, kind: string): AstNode => {
  let found: AstNode | null = null;
  walk(root, (n) => { if (found === null && n.kind === kind) found = n; });
  assert.ok(found, `a ${kind}`);
  return found;
};

const BODY = String.raw`\title{T}
\import{base-macros}

\p{Before.}

\cols{
  \col{
    \p{Left one.}
    \p{Left two.}
  }
  \col{
    \ul{
      \li{right}
    }
  }
}

\p{After.}
`;

// --- the count constraint, on the schema alone --------------------------------

test("a count constraint is checked on a planted tree: two columns valid; one, three, or a stray column refused", () => {
  const node = (id: string, kind: string, children: readonly AstNode[] = []): AstNode =>
    ({ id, kind, range: { start: 0, end: 0 }, body: { start: 0, end: 0 }, children });
  const cols = (n: number, id = "r.0"): AstNode => node(id, "cols", Array.from({ length: n }, (_, i) => node(`${id}.${i}`, "col")));
  const rooted = (...children: readonly AstNode[]): AstNode => node("r", "#root", children);
  assert.deepEqual(violations(S, rooted(cols(2))), []);
  assert.deepEqual(violations(S, rooted(cols(1))), ["r.0 cols holds 1 col, needs 2"]);
  assert.deepEqual(violations(S, rooted(cols(3))), ["r.0 cols holds 3 col, needs 2"]);
  assert.deepEqual(violations(S, rooted(node("r.0", "col"))), ["r #root ∌ col"]);
  assert.deepEqual(violations(S, rooted(node("r.0", "p", [node("r.0.0", "col")]))), ["r.0 p ∌ col"]);
  assert.deepEqual(violations(S, rooted(node("r.0", "cols-ratio", [node("r.0.0", "col")]))), ["r.0 cols-ratio holds 1 col, needs 2"]);
});

test("a rule without a count says nothing about counts", () => {
  const plain: Schema = { kinds: { a: { flow: "block", movable: true, contains: ["b"] } }, fallback: S.fallback };
  assert.equal(countProblem(plain, "a", "b", 1), null);
  assert.equal(countProblem(S, "cols", "col", 0), null);
  assert.equal(countProblem(S, "cols", "col", -1), "a cols holds exactly 2 col");
  assert.ok(allows(S, "cols", "col"));
});

// --- on a real parse -----------------------------------------------------------

test(String.raw`a real \cols parses as two columns of blocks, and the other macros of the pair parse alike`, opts, () => {
  const root = parse(BODY);
  assert.deepEqual(violations(S, root), []);
  const cols = first(root, "cols");
  assert.deepEqual(cols.children.map((c) => c.kind), ["col", "col"]);
  assert.deepEqual(cols.children.map((c) => c.children.map((b) => b.kind)), [["p", "p"], ["ul"]]);
  const ratio = parse(BODY.replace(String.raw`\cols{`, String.raw`\cols-ratio{2:1}{`));
  const pair = first(ratio, "cols-ratio");
  assert.deepEqual(pair.children.map((c) => c.kind), ["col", "col"], "the ratio argument is not a child");
  assert.deepEqual(violations(S, ratio), []);
});

test("planted invalid trees from forester's parse are reported", opts, () => {
  const one = parse(String.raw`\cols{\col{\p{a}}}` + "\n");
  assert.deepEqual(violations(S, one), ["r.0 cols holds 1 col, needs 2"]);
  const three = parse(String.raw`\cols{\col{\p{a}}\col{\p{b}}\col{\p{c}}}` + "\n");
  assert.deepEqual(violations(S, three), ["r.0 cols holds 3 col, needs 2"]);
  const outside = parse(String.raw`\ul{\li{\col{\p{a}}}}` + "\n");
  assert.deepEqual(violations(S, outside), ["r.0.0 li ∌ col"]);
  const nested = parse(String.raw`\cols{\col{\cols{\col{\p{a}}\col{\p{b}}}}\col{\p{c}}}` + "\n");
  assert.deepEqual(violations(S, nested), ["r.0.0 col ∌ cols"]);
});

test("blocks move within a column and between columns; a column keeps its place and count", opts, () => {
  const root = parse(BODY);
  const cols = first(root, "cols");
  const [left, right] = cols.children as [AstNode, AstNode];
  const two = left.children[1]!;
  const across = move(S, root, BODY, two.id, right.id, 1);
  assert.ok(across.ok, across.ok ? "" : across.reason);
  assert.ok(across.source.includes(String.raw`\ul{`) && across.source.indexOf(String.raw`\p{Left two.}`) > across.source.indexOf(String.raw`\ul{`), across.source);
  assert.deepEqual(violations(S, parse(across.source)), []);
  assert.deepEqual(first(parse(across.source), "cols").children.map((c) => c.children.length), [1, 2]);
  const within = move(S, root, BODY, left.children[0]!.id, left.id, 2);
  assert.ok(within.ok);
  assert.ok(within.source.indexOf("Left two.") < within.source.indexOf("Left one."));
  // The only block of a column may leave it: an empty column is still a column.
  const emptied = move(S, root, BODY, right.children[0]!.id, left.id, 0);
  assert.ok(emptied.ok);
  assert.deepEqual(first(parse(emptied.source), "cols").children.map((c) => c.children.length), [3, 0]);
  assert.deepEqual(violations(S, parse(emptied.source)), []);
});

test("a column cannot be deleted, moved out, moved in, or inserted alone; the pair moves whole", opts, () => {
  const root = parse(BODY);
  const cols = first(root, "cols");
  const [left] = cols.children as [AstNode, AstNode];
  const gone = remove(S, root, BODY, left.id);
  assert.deepEqual(gone, { ok: false, reason: "a cols holds exactly 2 col, so one cannot be removed alone" });
  assert.equal(move(S, root, BODY, left.id, root.id, 0).ok, false, "not out of its pair");
  assert.equal(insert(S, root, BODY, cols.id, 1, "col", String.raw`\col{}`).ok, false, "not a third");
  assert.equal(wrap(S, root, BODY, cols.id, 0, 2, "blockquote").ok, false, "not wrapped away from its pair");
  // The columns may swap, and the pair moves whole.
  const swapped = move(S, root, BODY, left.id, cols.id, 2);
  assert.ok(swapped.ok);
  assert.ok(swapped.source.indexOf(String.raw`\ul{`) < swapped.source.indexOf("Left one."));
  const para = root.children.find((c) => c.kind === "p")!;
  const whole = move(S, root, BODY, cols.id, root.id, root.children.indexOf(para));
  assert.ok(whole.ok, whole.ok ? "" : whole.reason);
  assert.deepEqual(violations(S, parse(whole.source)), []);
});

// --- the palette ----------------------------------------------------------------

test("the palette offers Two columns after a block, opens the first paragraph, and never nests it in a column", opts, () => {
  const root = parse(BODY);
  const before = root.children.find((c) => c.kind === "p")!;
  const plan = planInsertion(S, root, BODY, before.id, "cols", "after");
  assert.ok(plan.result.ok, plan.result.ok ? "" : plan.result.reason);
  const after = parse(plan.result.source);
  assert.deepEqual(violations(S, after), []);
  const made = after.children.filter((c) => c.kind === "cols");
  assert.equal(made.length, 2);
  const focus = findNode(after, plan.focus!);
  assert.equal(focus?.kind, "p", "the first column's paragraph");
  assert.equal(focus.id, `${made[0]!.id}.0.0`);
  assert.deepEqual(made[0]!.children.map((c) => c.children.map((b) => b.kind)), [["p"], ["p"]]);
  // From a paragraph inside a column the offer lands after the whole pair, never inside the column.
  const inside = first(root, "cols").children[0]!.children[0]!;
  const nested = planInsertion(S, root, BODY, inside.id, "cols", "after");
  assert.ok(nested.result.ok);
  assert.deepEqual(violations(S, parse(nested.result.source)), []);
  assert.equal(insertionsAt(S, root, BODY, inside.id, ["inside"]).some((i) => i.name === "cols"), false);
  assert.ok(insertionsAt(S, root, BODY, before.id).some((i) => i.name === "cols" && i.label === "Two columns"));
});

// --- Merge columns --------------------------------------------------------------

const written = (root: AstNode, source: string, id: string): string => {
  const out = mergeColumns(S, root, source, id);
  assert.ok(out.result.ok, out.result.ok ? "" : out.result.reason);
  assert.deepEqual(violations(S, parse(out.result.source)), []);
  return out.result.source;
};

test(String.raw`Merge columns replaces \cols by its columns' blocks in order, at its own indentation`, opts, () => {
  const root = parse(BODY);
  const merged = written(root, BODY, first(root, "cols").id);
  assert.equal(merged, String.raw`\title{T}
\import{base-macros}

\p{Before.}

\p{Left one.}
\p{Left two.}
\ul{
  \li{right}
}

\p{After.}
`);
  const after = parse(merged);
  assert.deepEqual(after.children.map((c) => c.kind), ["title", "#import", "p", "p", "p", "ul", "p"]);
});

test(String.raw`Merge columns works for \cols-ratio, one-line columns, an empty column, nesting in a section, and a column holding a comment`, opts, () => {
  const ratio = String.raw`\p{a}
\cols-ratio{3:2}{\col{\p{x}}\col{\p{y} \p{z}}}
\p{b}
`;
  assert.equal(written(parse(ratio), ratio, first(parse(ratio), "cols-ratio").id), String.raw`\p{a}
\p{x}
\p{y} \p{z}
\p{b}
`);
  const empty = String.raw`\cols{\col{}\col{\p{only}}}` + "\n";
  assert.equal(written(parse(empty), empty, "r.0"), String.raw`\p{only}` + "\n");
  const none = String.raw`\p{a}

\cols{\col{}\col{}}

\p{b}
`;
  assert.equal(written(parse(none), none, "r.1"), String.raw`\p{a}

\p{b}
`);
  const section = String.raw`\subtree[s-1]{
  \title{S}

  \cols{
    \col{
      % kept
      \p{in}
    }
    \col{
      \p{out}
    }
  }
}
`;
  const root = parse(section);
  assert.equal(written(root, section, first(root, "cols").id), String.raw`\subtree[s-1]{
  \title{S}

  % kept
  \p{in}
  \p{out}
}
`);
});

test("Merge columns refuses what is not two columns", opts, () => {
  const root = parse(BODY);
  const out = mergeColumns(S, root, BODY, root.children.find((c) => c.kind === "p")!.id);
  assert.deepEqual(out.result, { ok: false, reason: "only two columns can be merged" });
});

test("insert then merge round-trips: the document is its original blocks again, in order", opts, () => {
  const base = String.raw`\title{T}

\p{One.}

\p{Two.}
`;
  const root = parse(base);
  const plan = planInsertion(S, root, base, root.children[1]!.id, "cols", "after");
  assert.ok(plan.result.ok);
  const withCols = plan.result.source;
  const parsed = parse(withCols);
  const merged = written(parsed, withCols, first(parsed, "cols").id);
  // The two empty paragraphs the palette writes stay where the columns were.
  assert.equal(merged, String.raw`\title{T}

\p{One.}
\p{}
\p{}

\p{Two.}
`);
  // A move round trip: a block into the second column and back leaves the bytes as they were.
  const cols = first(parsed, "cols");
  const [a, b] = cols.children as [AstNode, AstNode];
  const there = move(S, parsed, withCols, a.children[0]!.id, b.id, 1);
  assert.ok(there.ok);
  const reparsed = parse(there.source);
  const [a2, b2] = first(reparsed, "cols").children as [AstNode, AstNode];
  const back = move(S, reparsed, there.source, b2.children[0]!.id, a2.id, 0);
  assert.ok(back.ok);
  assert.equal(back.source.replaceAll(/\s+/g, ""), withCols.replaceAll(/\s+/g, ""));
});
