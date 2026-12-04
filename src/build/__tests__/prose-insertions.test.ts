/**
 * Insertion by prefix (src/build/prose/insertions.ts), on forester's own
 * parse: what is offered where, that each offer writes a tree forester still
 * parses with the new element where it was offered, and that the focus id
 * names the element to type into.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { findNode, walk, type AstNode } from "../prose/ast";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { INSERTABLES, insertionsAt, planInsertion } from "../prose/insertions";
import { violations } from "../prose/schema";
import { hasForester, parseWithForester } from "./forester-syntax";

const TREE = String.raw`\title{T}
\import{base-macros}

\p{First paragraph.}

\ul{
  \li{an item}
  \li{
    \p{a paragraph in an item}
  }
}

\table{
  \tr{\td{cell}}
}
`;

const parse = (src: string): AstNode => parseWithForester(S, [src], "prose-insertions")[0]!;

/** The node of `kind` whose text contains `text`. */
const nodeWith = (root: AstNode, src: string, kind: string, text: string): AstNode => {
  let found: AstNode | null = null;
  walk(root, (n) => { if (found === null && n.kind === kind && src.slice(n.range.start, n.range.end).includes(text)) found = n; });
  assert.ok(found, `a ${kind} with "${text}"`);
  return found;
};

/** The argument an offer that takes one is planned with (any address forester accepts). */
const argFor = (name: string): string | undefined => (INSERTABLES.find((x) => x.name === name)?.takes === undefined ? undefined : "0001");

const offered = (root: AstNode, id: string): Record<string, string> =>
  Object.fromEntries(insertionsAt(S, root, TREE, id).map((i) => [i.name, `${i.after}@${i.targetId}[${i.index}]`]));

test("a top-level paragraph is offered every block after it, and no list item", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const p = nodeWith(root, TREE, "p", "First paragraph");
  const offers = offered(root, p.id);
  assert.deepEqual(Object.keys(offers).sort(), ["blockquote", "codeblock", "cols", "grammar", "hr", "infrule", "math", "ol", "p", "quiver", "subtree", "table", "transclude", "ul"]);
  for (const where of Object.values(offers)) assert.ok(where.startsWith("p@r["), where);
});

test("a list item is offered another item after it, and blocks after the list", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const li = nodeWith(root, TREE, "li", "an item");
  const offers = offered(root, li.id);
  assert.equal(offers["li"], `li@${parentId(li)}[${index(root, li) + 1}]`);
  // A paragraph may not go in a list: it lands after the whole list.
  assert.match(offers["p"]!, /^ul@r\[/);
});

test("a paragraph inside an item takes blocks inside the item and items after it", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const p = nodeWith(root, TREE, "p", "a paragraph in an item");
  const offers = offered(root, p.id);
  assert.match(offers["p"]!, /^p@/);
  assert.match(offers["ul"]!, /^p@/, "a nested list, inside the item");
  assert.match(offers["li"]!, /^li@/, "the next item of the outer list");
});

test("a table cell offers blocks after the table only", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const td = nodeWith(root, TREE, "td", "cell");
  const offers = offered(root, td.id);
  assert.equal(offers["li"], undefined);
  for (const where of Object.values(offers)) assert.match(where, /^table@r\[/);
});

test("every offer writes a tree forester parses, within the schema, with the element in place and focus on it", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const starts = ["First paragraph", "an item", "a paragraph in an item", "cell"].map((t) =>
    nodeWith(root, TREE, t === "an item" ? "li" : (t === "cell" ? "td" : "p"), t));
  const cases = starts.flatMap((n) => insertionsAt(S, root, TREE, n.id).map((offer) => ({ n, offer })));
  assert.ok(cases.length >= 15, `${cases.length} cases`);
  const planned = cases.map(({ n, offer }) => {
    const plan = planInsertion(S, root, TREE, n.id, offer.name, "after", argFor(offer.name));
    assert.ok(plan.result.ok, `${offer.name} from ${n.kind}: ${plan.result.ok ? "" : plan.result.reason}`);
    return { offer, plan, source: plan.result.source };
  });
  const after = parseWithForester(S, planned.map((p) => p.source), "prose-insertions");
  for (const [i, { offer, plan, source }] of planned.entries()) {
    const tree = after[i]!;
    const where = `${offer.name} at ${offer.targetId}[${offer.index}]`;
    assert.deepEqual(violations(S, tree), [], `${where}: within the schema`);
    const item = INSERTABLES.find((x) => x.name === offer.name)!;
    const inserted = findNode(tree, `${offer.targetId}.${offer.index}`);
    assert.equal(inserted?.kind, item.kind, `${where}: the new node is there`);
    if (item.focus === null) { assert.equal(plan.focus, null); continue; }
    const focused = findNode(tree, plan.focus!);
    assert.ok(focused !== null, `${where}: focus names a node`);
    // Text opens for typing, empty; a block with an editor of its own (a formula, a figure, a section) opens itself.
    if (["p", "li", "td"].includes(focused.kind)) assert.equal(source.slice(focused.body!.start, focused.body!.end), "", `${where}: an empty body to type into`);
    else assert.equal(focused.kind, item.kind, `${where}: focus is the new ${item.kind}`);
  }
});

test("a list inserted after an indented paragraph keeps the file's indentation", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const p = nodeWith(root, TREE, "p", "a paragraph in an item");
  const plan = planInsertion(S, root, TREE, p.id, "ul");
  assert.ok(plan.result.ok);
  assert.ok(plan.result.source.includes("    \\p{a paragraph in an item}\n    \\ul{\n      \\li{}\n    }\n  }"), plan.result.source);
});

test("an unknown name, or one the schema forbids from here, is refused with a reason", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const p = nodeWith(root, TREE, "p", "First paragraph");
  const unknown = planInsertion(S, root, TREE, p.id, "script");
  assert.equal(unknown.result.ok, false);
  const td = nodeWith(root, TREE, "td", "cell");
  const forbidden = planInsertion(S, root, TREE, td.id, "li");
  assert.ok(!forbidden.result.ok && forbidden.result.reason.includes("may not go here"));
});

function parentId(n: AstNode): string {
  return n.id.slice(0, n.id.lastIndexOf("."));
}

function index(root: AstNode, n: AstNode): number {
  return findNode(root, parentId(n))!.children.indexOf(n);
}

test("before a block walks outwards as after does; inside a container appends at its end, and only there", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const first = nodeWith(root, TREE, "p", "First paragraph");
  const before = Object.fromEntries(insertionsAt(S, root, TREE, first.id, ["before"]).map((i) => [i.name, `${i.targetId}[${i.index}]`]));
  assert.equal(before["p"], `r[${index(root, first)}]`, "a paragraph right before the first block");
  const item = nodeWith(root, TREE, "li", "an item");
  const beforeItem = Object.fromEntries(insertionsAt(S, root, TREE, item.id, ["before"]).map((i) => [i.name, `${i.targetId}[${i.index}]`]));
  assert.equal(beforeItem["li"], `${parentId(item)}[0]`, "an item before the first item");
  const list = findNode(root, parentId(item))!;
  const inside = insertionsAt(S, root, TREE, list.id, ["inside"]);
  assert.deepEqual(inside.map((i) => i.name), ["li"], "a list takes only items inside");
  assert.equal(inside[0]!.index, list.children.length);
  // A paragraph takes no block inside it.
  assert.deepEqual(insertionsAt(S, root, TREE, first.id, ["inside"]), []);
  for (const offer of [...insertionsAt(S, root, TREE, first.id, ["before"]), ...inside]) {
    const plan = planInsertion(S, root, TREE, offer.side === "inside" ? list.id : first.id, offer.name, offer.side, argFor(offer.name));
    assert.ok(plan.result.ok, offer.name);
    if (!plan.result.ok) continue;
    const [after] = parseWithForester(S, [plan.result.source], "prose-insertions");
    assert.deepEqual(violations(S, after!), [], `${offer.name} ${offer.side}`);
  }
});

test("a block put first after the header keeps the header's blank line above it", { skip: !hasForester }, () => {
  const root = parse(TREE);
  const first = nodeWith(root, TREE, "p", "First paragraph");
  const plan = planInsertion(S, root, TREE, first.id, "p", "before");
  assert.ok(plan.result.ok);
  if (plan.result.ok) assert.equal(plan.result.source, TREE.replace("\\import{base-macros}\n\n\\p{First", "\\import{base-macros}\n\n\\p{}\n\\p{First"));
});
