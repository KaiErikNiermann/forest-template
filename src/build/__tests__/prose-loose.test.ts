/**
 * Loose inline content (src/build/prose/from-syntax.ts LOOSE_KIND, TASK-52): inline nodes written straight inside
 * a tree's top level or a subtree are grouped, run by run, into a "#loose" node spanning the run, which the
 * schema treats as a movable block holding inline content. Containers that hold inline content themselves (a
 * paragraph, a list item, a \solution) are left as they are, and so is a schema without the kind. On forester's
 * own parse.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AstNode } from "../prose/ast";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { LOOSE_KIND } from "../prose/from-syntax";
import { violations } from "../prose/schema";
import { hasForester, parseWithForester } from "./forester-syntax";

const TREE = String.raw`\title{T}
\import{base-macros}

\strong{
  Consider #{A}
}
#{x} \em{y}

\p{a paragraph \strong{inside}}

\strong{second run}

\subtree{
  \title{S}
  \em{in a subtree}
  \p{d}
}

\ul{\li{\strong{in an item} text}}
`;

const kinds = (nodes: readonly AstNode[]): string[] => nodes.map((n) => n.kind);
const parse = (source: string): AstNode => parseWithForester(S, [source], "prose-loose")[0]!;

test("each run of top-level inline nodes is one #loose node spanning the run, with ids under it", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const top = root.children.filter((n) => n.kind !== "title" && n.kind !== "#import");
  assert.deepEqual(kinds(top), [LOOSE_KIND, "p", LOOSE_KIND, "subtree", "ul"]);
  const [first, , second] = top;
  assert.deepEqual(kinds(first!.children), ["strong", "#math-inline", "em"]);
  assert.equal(TREE.slice(first!.range.start, first!.range.end), String.raw`\strong{
  Consider #{A}
}
#{x} \em{y}`);
  assert.deepEqual(first!.body, first!.range);
  for (const [i, child] of first!.children.entries()) assert.equal(child.id, `${first!.id}.${String(i)}`);
  assert.equal(TREE.slice(second!.range.start, second!.range.end), String.raw`\strong{second run}`);
  // Within the paragraph, nothing is grouped.
  assert.deepEqual(kinds(top[1]!.children), ["#text", "strong"]);
});

test("a subtree's loose run is grouped too; a list item's inline content is not", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const subtree = root.children.find((n) => n.kind === "subtree")!;
  assert.deepEqual(kinds(subtree.children.filter((n) => n.kind !== "title")), [LOOSE_KIND, "p"]);
  const item = root.children.find((n) => n.kind === "ul")!.children[0]!;
  assert.deepEqual(kinds(item.children), ["strong", "#text"]);
});

test("the grouped tree is within the schema", { skip: !hasForester }, () => {
  assert.deepEqual(violations(S, parse(TREE)), []);
});

test("a schema without the kind leaves loose content as it was", { skip: !hasForester }, () => {
  const kindsWithout = Object.fromEntries(Object.entries(S.kinds).filter(([k]) => k !== LOOSE_KIND));
  const root = parseWithForester({ ...S, kinds: kindsWithout }, [TREE], "prose-loose")[0]!;
  assert.equal(root.children.some((n) => n.kind === LOOSE_KIND), false);
  assert.ok(root.children.some((n) => n.kind === "strong"));
});
