/**
 * Which element an edit leaves empty and removes (src/build/prose/emptied.ts),
 * on forester's own parse of each tree, at the bytes an editor's write left.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { emptiedBy, isEmptyNode, type Written } from "../prose/emptied";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { toView, type ViewNode } from "../prose/view";
import { hasForester, parseWithForester } from "./forester-syntax";

const skip = !hasForester;

/** The view of `tree` written with `⟨⟩` marking where the edit wrote (an empty range: its bytes were deleted). */
const at = (tree: string): { readonly root: ViewNode; readonly range: Written } => {
  const start = Buffer.byteLength(tree.slice(0, tree.indexOf("⟨")), "utf8");
  const source = tree.replace("⟨", "").replace("⟩", "");
  const end = Buffer.byteLength(tree.slice(0, tree.indexOf("⟩")).replace("⟨", ""), "utf8");
  const [root] = parseWithForester(S, [source], "emptied-test");
  return { root: toView(S, root!, source, "t.tree", "d").root, range: { start, end } };
};

/** The source of what `emptiedBy` removes, or null. */
const removed = (tree: string): string | null => {
  const { root, range } = at(tree);
  return emptiedBy(root, range)?.excerpt ?? null;
};

const HEAD = String.raw`\title{T}
\p{Before.}
`;

test("an emptied paragraph goes", { skip }, () => {
  assert.equal(removed(`${HEAD}\\p{⟨⟩}\n\\p{After.}\n`), String.raw`\p{}`);
});

test("a paragraph holding only empty inline styles goes", { skip }, () => {
  assert.equal(removed(`${HEAD}\\p{ \\em{⟨⟩} \\code{} }\n`), String.raw`\p{ \em{} \code{} }`);
});

test("a paragraph with text left stays", { skip }, () => {
  assert.equal(removed(`${HEAD}\\p{a⟨⟩}\n`), null);
});

test("an emptied formula and code block go", { skip }, () => {
  assert.equal(removed(`${HEAD}##{⟨ ⟩}\n`), "##{ }");
  assert.equal(removed(`${HEAD}\\codeblock{rust}{⟨⟩}\n`), String.raw`\codeblock{rust}{}`);
  assert.equal(removed(`${HEAD}\\codeblock{rust}{⟨x⟩}\n`), null);
});

test("a figure written back to its stub goes, one with content stays", { skip }, () => {
  assert.equal(removed(`${HEAD}\\infrule{\n  \\inferrule{⟨ ⟩}{ }\n}\n`), "\\infrule{\n  \\inferrule{ }{ }\n}");
  assert.equal(removed(`${HEAD}\\grammar{\n  {⟨⟩} ::= {}\n}\n`), "\\grammar{\n  {} ::= {}\n}");
  assert.equal(removed(`${HEAD}\\infrule{\n  \\inferrule{⟨a⟩}{ }\n}\n`), null);
});

test("the middle item of a list emptied out stays", { skip }, () => {
  assert.equal(removed(`${HEAD}\\ul{\n  \\li{a}\n  \\li{⟨⟩}\n  \\li{c}\n}\n`), null);
});

test("a list whose only item is emptied goes whole", { skip }, () => {
  assert.equal(removed(`${HEAD}\\ul{\n  \\li{⟨⟩}\n}\n`), "\\ul{\n  \\li{}\n}");
});

test("the only paragraph of a list item, column or section stays", { skip }, () => {
  assert.equal(removed(`${HEAD}\\ul{\n  \\li{\\p{⟨⟩}}\n  \\li{b}\n}\n`), null);
  assert.equal(removed(`${HEAD}\\cols{\n  \\col{\n    \\p{⟨⟩}\n  }\n  \\col{\n    \\p{b}\n  }\n}\n`), null);
  assert.equal(removed(`${HEAD}\\subtree{\n  \\title{S}\n  \\p{⟨⟩}\n}\n`), null);
});

test("one of two paragraphs in a section goes", { skip }, () => {
  assert.equal(removed(`${HEAD}\\subtree{\n  \\title{S}\n  \\p{⟨⟩}\n  \\p{b}\n}\n`), String.raw`\p{}`);
});

test("a quotation left holding one empty paragraph goes whole", { skip }, () => {
  assert.equal(removed(`${HEAD}\\blockquote{\n  \\p{⟨⟩}\n}\n`), "\\blockquote{\n  \\p{}\n}");
});

test("a table cell emptied out stays, and so does the table", { skip }, () => {
  assert.equal(removed(`${HEAD}\\table{\n  \\tr{\\td{⟨⟩} \\td{}}\n}\n`), null);
});

test("an empty range on a block's edge judges the block around it, not its neighbour", { skip }, () => {
  // The deletion point is the edge between two paragraphs, inside neither: the root holds it, and nothing goes.
  assert.equal(removed(`${HEAD}\\p{}⟨⟩\n\\p{b}\n`), null);
});

test("a rule, a transclusion and a section draw something with nothing typed", { skip }, () => {
  const { root } = at(`${HEAD}\\hr\n\\transclude{x}\n\\subtree{\\title{}}\n⟨⟩`);
  for (const kind of ["hr", "transclude", "subtree"]) {
    const node = root.children.find((c) => c.kind === kind);
    assert.ok(node !== undefined, kind);
    assert.equal(isEmptyNode(node), false, kind);
  }
});
