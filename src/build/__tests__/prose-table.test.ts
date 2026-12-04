/**
 * Row and column rewrites of a table (src/build/prose/table.ts), on
 * forester's own parse: the exact source each writes, that forester parses it
 * back within the schema, and where the focus lands.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { findNode, walk, type AstNode } from "../prose/ast";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { violations } from "../prose/schema";
import { tableRewrite } from "../prose/table";
import type { TypingResult } from "../prose/typing";
import { hasForester, parseWithForester } from "./forester-syntax";

const parse = (src: string): AstNode => parseWithForester(S, [src], "prose-table")[0]!;
const opts = { skip: !hasForester };

const TREE = String.raw`\title{T}

\table{
  \tr{\th{A} \th{B}}
  \tr{\td{a1} \td{b1}}
  \tr{\td{a2} \td{b2}}
}
`;

/** The first `kind` node whose source is `text`. */
const cell = (root: AstNode, src: string, text: string): AstNode => {
  let found: AstNode | null = null;
  walk(root, (n) => { if (found === null && (n.kind === "td" || n.kind === "th") && src.slice(n.range.start, n.range.end).includes(`{${text}}`)) found = n; });
  if (found === null) throw new Error(`no cell ${text}`);
  return found;
};

/** The rewrite's source, checked to parse within the schema, and the text at its focus. */
const after = (out: TypingResult): { src: string; focus: string | null } => {
  assert.ok(out.result.ok, out.result.ok ? "" : out.result.reason);
  const src = out.result.source;
  const root = parse(src);
  assert.deepEqual(violations(S, root), [], src);
  const node = out.focus === null ? null : findNode(root, out.focus);
  return { src, focus: node === null ? null : src.slice(node.range.start, node.range.end) };
};

test("a row below a body row has as many empty cells, and opens its first", opts, () => {
  const root = parse(TREE);
  const { src, focus } = after(tableRewrite(S, root, TREE, cell(root, TREE, "a1").id, "row-after"));
  assert.ok(src.includes("  \\tr{\\td{a1} \\td{b1}}\n  \\tr{\\td{} \\td{}}\n  \\tr{\\td{a2}"), src);
  assert.equal(focus, String.raw`\td{}`);
});

test("a row above the first", opts, () => {
  const root = parse(TREE);
  const { src } = after(tableRewrite(S, root, TREE, cell(root, TREE, "A").id, "row-before"));
  assert.ok(src.includes("\\table{\n  \\tr{\\td{} \\td{}}\n  \\tr{\\th{A}"), src);
});

test("a column right of a cell: a header cell in the header row, an empty cell in each body row, the anchor's new cell in focus", opts, () => {
  const root = parse(TREE);
  const { src, focus } = after(tableRewrite(S, root, TREE, cell(root, TREE, "a1").id, "col-after"));
  assert.ok(src.includes(String.raw`\tr{\th{A} \th{} \th{B}}`), src);
  assert.ok(src.includes(String.raw`\tr{\td{a1} \td{} \td{b1}}`), src);
  assert.ok(src.includes(String.raw`\tr{\td{a2} \td{} \td{b2}}`), src);
  assert.equal(focus, String.raw`\td{}`);
});

test("a column left of the first", opts, () => {
  const root = parse(TREE);
  const { src } = after(tableRewrite(S, root, TREE, cell(root, TREE, "A").id, "col-before"));
  assert.ok(src.includes(String.raw`\tr{\th{} \th{A} \th{B}}`) && src.includes(String.raw`\tr{\td{} \td{a2} \td{b2}}`), src);
});

test("deleting a column takes the cell and its separator out of every row; added then deleted gives the source back", opts, () => {
  const root = parse(TREE);
  const { src } = after(tableRewrite(S, root, TREE, cell(root, TREE, "B").id, "col-delete"));
  assert.ok(src.includes(String.raw`\tr{\th{A}}`) && src.includes(String.raw`\tr{\td{a2}}`), src);
  const first = after(tableRewrite(S, root, TREE, cell(root, TREE, "A").id, "col-delete")).src;
  assert.ok(first.includes(String.raw`\tr{\th{B}}`) && first.includes(String.raw`\tr{\td{b1}}`), first);
  // Round trip: a column added right of a1, then that new column deleted.
  const added = after(tableRewrite(S, root, TREE, cell(root, TREE, "a1").id, "col-after"));
  const root2 = parse(added.src);
  const newCell = findNode(root2, tableRewrite(S, root, TREE, cell(root, TREE, "a1").id, "col-after").focus!)!;
  assert.equal(after(tableRewrite(S, root2, added.src, newCell.id, "col-delete")).src, TREE);
});

test("the only column cannot be deleted", opts, () => {
  const src = String.raw`\table{
  \tr{\td{x}}
}
`;
  const root = parse(src);
  assert.equal(tableRewrite(S, root, src, cell(root, src, "x").id, "col-delete").result.ok, false);
});

test("moving a column swaps it with its neighbour in every row, and back gives the source", opts, () => {
  const root = parse(TREE);
  const moved = tableRewrite(S, root, TREE, cell(root, TREE, "a1").id, "col-right");
  const { src, focus } = after(moved);
  assert.ok(src.includes(String.raw`\tr{\th{B} \th{A}}`) && src.includes(String.raw`\tr{\td{b2} \td{a2}}`), src);
  assert.equal(focus, String.raw`\td{a1}`);
  const root2 = parse(src);
  assert.equal(after(tableRewrite(S, root2, src, cell(root2, src, "a1").id, "col-left")).src, TREE);
  assert.equal(tableRewrite(S, root, TREE, cell(root, TREE, "a1").id, "col-left").result.ok, false);
});

test("a row shorter than the column keeps its cells; an added column is appended to it", opts, () => {
  const src = String.raw`\table{
  \tr{\td{p} \td{q} \td{r}}
  \tr{\td{s}}
}
`;
  const root = parse(src);
  const out = after(tableRewrite(S, root, src, cell(root, src, "r").id, "col-after")).src;
  assert.ok(out.includes(String.raw`\tr{\td{p} \td{q} \td{r} \td{}}`) && out.includes(String.raw`\tr{\td{s} \td{}}`), out);
  const del = after(tableRewrite(S, root, src, cell(root, src, "r").id, "col-delete")).src;
  assert.ok(del.includes(String.raw`\tr{\td{s}}`) && del.includes(String.raw`\tr{\td{p} \td{q}}`), del);
});

test("a node outside a table is refused", opts, () => {
  const src = String.raw`\p{x}` + "\n";
  const root = parse(src);
  const p = root.children[0]!;
  assert.equal(tableRewrite(S, root, src, p.id, "row-after").result.ok, false);
});

test("a row deleted takes its line; the only row is refused", opts, () => {
  const root = parse(TREE);
  const { src } = after(tableRewrite(S, root, TREE, cell(root, TREE, "b1").id, "row-delete"));
  assert.equal(src, TREE.replace("  \\tr{\\td{a1} \\td{b1}}\n", ""));
  const one = String.raw`\table{
  \tr{\td{x}}
}
`;
  const r1 = parse(one);
  assert.equal(tableRewrite(S, r1, one, cell(r1, one, "x").id, "row-delete").result.ok, false);
});

test("a row moved down then up gives the source back, and its cell stays in focus", opts, () => {
  const root = parse(TREE);
  const down = after(tableRewrite(S, root, TREE, cell(root, TREE, "b1").id, "row-down"));
  assert.ok(down.src.includes("  \\tr{\\td{a2} \\td{b2}}\n  \\tr{\\td{a1} \\td{b1}}\n"), down.src);
  assert.equal(down.focus, String.raw`\td{b1}`);
  const root2 = parse(down.src);
  const up = after(tableRewrite(S, root2, down.src, cell(root2, down.src, "a1").id, "row-up"));
  assert.equal(up.src, TREE);
  assert.equal(up.focus, String.raw`\td{a1}`);
  assert.equal(tableRewrite(S, root, TREE, cell(root, TREE, "A").id, "row-up").result.ok, false);
  assert.equal(tableRewrite(S, root, TREE, cell(root, TREE, "a2").id, "row-down").result.ok, false);
});
