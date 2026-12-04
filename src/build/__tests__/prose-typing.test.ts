/**
 * The rewrites typing makes (src/build/prose/typing.ts), on forester's own
 * parse: the exact source each writes, that forester parses it into the blocks the
 * keys mean, that the focus id names the block to type in next, and the refusals.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { findNode, walk, type AstNode } from "../prose/ast";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { violations } from "../prose/schema";
import { indent, merge, outdent, split, type TypingResult } from "../prose/typing";
import { hasForester, parseWithForester } from "./forester-syntax";

const parse = (src: string): AstNode => parseWithForester(S, [src], "prose-typing")[0]!;
const opts = { skip: !hasForester };

/** The innermost node of `kind` whose source contains `text`. */
const nodeWith = (root: AstNode, src: string, kind: string, text: string): AstNode => {
  let found: AstNode | null = null;
  // The innermost: an item holding a nested list also holds its items' text.
  walk(root, (n) => { if (n.kind === kind && src.slice(n.range.start, n.range.end).includes(text)) found = n; });
  assert.ok(found, `a ${kind} with "${text}"`);
  return found;
};

/** The new source, checked to parse within the schema with `focus` naming a `kind` that holds `focusText`. */
const written = (out: TypingResult, kind: string, focusText: string): string => {
  assert.ok(out.result.ok, out.result.ok ? "" : out.result.reason);
  const source = out.result.source;
  const root = parse(source);
  assert.deepEqual(violations(S, root), []);
  const focus = out.focus === null ? null : findNode(root, out.focus);
  assert.equal(focus?.kind, kind, `focus ${out.focus}`);
  assert.ok(source.slice(focus.range.start, focus.range.end).includes(focusText), `focus holds "${focusText}": ${source.slice(focus.range.start, focus.range.end)}`);
  return source;
};

const TREE = String.raw`\title{T}

\p{First #{x} part. Second part.}

\p{
  Spread over
  lines.
}

\ul{
  \li{one}
  \li{two}
  \li{three}
}
`;

test("Enter splits a paragraph at the caret, the formula staying on its side", opts, () => {
  const root = parse(TREE);
  const p = nodeWith(root, TREE, "p", "First");
  const at = TREE.indexOf("Second");
  const out = written(split(S, root, TREE, p.id, at), "p", "Second part.");
  assert.equal(out, TREE.replace(String.raw`\p{First #{x} part. Second part.}`, String.raw`\p{First #{x} part. }` + "\n\n" + String.raw`\p{Second part.}`));
});

test("a split keeps a multi-line block's layout; at the end it makes an empty block", opts, () => {
  const root = parse(TREE);
  const p = nodeWith(root, TREE, "p", "Spread");
  const mid = written(split(S, root, TREE, p.id, TREE.indexOf("lines.")), "p", "lines.");
  assert.ok(mid.includes("\\p{\n  Spread over \n}\n\n\\p{\n  lines.\n}"), mid);
  const li = nodeWith(root, TREE, "li", "two");
  const end = written(split(S, root, TREE, li.id, TREE.indexOf("two") + 3), "li", String.raw`\li{}`);
  assert.ok(end.includes("  \\li{two}\n  \\li{}\n  \\li{three}"), end);
});

test("a split inside a formula is refused", opts, () => {
  const root = parse(TREE);
  const p = nodeWith(root, TREE, "p", "First");
  const out = split(S, root, TREE, p.id, TREE.indexOf("{x}") + 1);
  assert.equal(out.result.ok, false);
});

test("Backspace merges a block into the one before, writing exactly the joined text", opts, () => {
  const root = parse(TREE);
  const li = nodeWith(root, TREE, "li", "two");
  const out = written(merge(S, root, TREE, li.id), "li", "onetwo");
  assert.equal(out, TREE.replace("  \\li{one}\n  \\li{two}", String.raw`  \li{onetwo}`));
  const p = nodeWith(root, TREE, "p", "Spread");
  const joined = written(merge(S, root, TREE, p.id), "p", "Second part.Spread over");
  assert.ok(joined.includes("\\p{First #{x} part. Second part.Spread over\n  lines.}"), joined);
});

test("a split then a merge gives back the text: the space at the cut kept, a word cut in two joined again", opts, () => {
  const roundTrip = (owner: string, at: number): string => {
    const root = parse(TREE);
    const once = split(S, root, TREE, nodeWith(root, TREE, "p", owner).id, at);
    assert.ok(once.result.ok);
    const after = once.result.source;
    const back = merge(S, parse(after), after, once.focus!);
    assert.ok(back.result.ok);
    return back.result.source;
  };
  assert.equal(roundTrip("First", TREE.indexOf("Second")), TREE);
  assert.equal(roundTrip("First", TREE.indexOf("Second") - 1), TREE);
  assert.equal(roundTrip("First", TREE.indexOf("cond")), TREE);
  // At the start: an empty block before, and the merge into it keeps the block's layout.
  assert.equal(roundTrip("Spread", TREE.indexOf("Spread")), TREE);
  assert.equal(roundTrip("First", TREE.indexOf("First")), TREE);
  // Across a line break of the source the join is a space, as the line break showed.
  assert.ok(roundTrip("Spread", TREE.indexOf("lines.")).includes("\\p{\n  Spread over lines.\n}"));
});

test("merging the first item, or across a different kind, is refused", opts, () => {
  const root = parse(TREE);
  assert.equal(merge(S, root, TREE, nodeWith(root, TREE, "li", "one").id).result.ok, false);
  assert.equal(merge(S, root, TREE, nodeWith(root, TREE, "ul", "one").id).result.ok, false);
});

test("Tab nests an item in a new list under the one before; again, into that list", opts, () => {
  const root = parse(TREE);
  const two = nodeWith(root, TREE, "li", "two");
  const once = written(indent(S, root, TREE, two.id), "li", "two");
  assert.ok(once.includes("  \\li{one\n    \\ul{\n      \\li{two}\n    }\n  }\n  \\li{three}"), once);
  const root2 = parse(once);
  const three = nodeWith(root2, once, "li", "three");
  const twice = written(indent(S, root2, once, three.id), "li", "three");
  assert.ok(twice.includes("      \\li{two}\n      \\li{three}\n    }"), twice);
});

test("Shift+Tab unnests the last nested item after its owner, and a sole one takes the list with it", opts, () => {
  const nested = TREE.replace("  \\li{one}\n  \\li{two}", "  \\li{one\n    \\ul{\n      \\li{two}\n    }\n  }");
  const root = parse(nested);
  const two = nodeWith(root, nested, "li", "two");
  const out = written(outdent(S, root, nested, two.id), "li", "two");
  assert.ok(out.includes("  \\li{one}\n  \\li{two}\n  \\li{three}"), out);
  assert.equal(outdent(S, root, nested, nodeWith(root, nested, "li", "three").id).result.ok, false);
});

test("Tab then Shift+Tab gives the tree back byte for byte, the owner's text on one line or on lines of its own", opts, () => {
  const tall = TREE.replace(String.raw`  \li{one}`, "  \\li{\n    one\n  }");
  for (const src of [TREE, tall]) {
    const root = parse(src);
    const once = indent(S, root, src, nodeWith(root, src, "li", "two").id);
    assert.ok(once.result.ok);
    const nested = once.result.source;
    const back = outdent(S, parse(nested), nested, once.focus!);
    assert.ok(back.result.ok);
    assert.equal(back.result.source, src);
  }
});

test("the first item cannot be indented", opts, () => {
  const root = parse(TREE);
  assert.equal(indent(S, root, TREE, nodeWith(root, TREE, "li", "one").id).result.ok, false);
});

test("a split between the backslash and the % of an escape is refused", opts, () => {
  const src = String.raw`\p{50\% off}` + "\n";
  const root = parse(src);
  const p = nodeWith(root, src, "p", "50");
  assert.equal(split(S, root, src, p.id, src.indexOf("%")).result.ok, false);
  assert.equal(split(S, root, src, p.id, src.indexOf(" off")).result.ok, true);
});

test("Shift+Tab is refused when text follows the nested list in its item", opts, () => {
  const src = "\\ul{\n  \\li{one\n    \\ul{\n      \\li{two}\n    }\n    after\n  }\n}\n";
  const root = parse(src);
  assert.equal(outdent(S, root, src, nodeWith(root, src, "li", "two").id).result.ok, false);
});

const MIDDLE = "\\ul{\n  \\li{one\n    \\ul{\n      \\li{a}\n      \\li{b}\n      \\li{c}\n      \\li{d}\n    }\n  }\n  \\li{two}\n}\n";

test("Shift+Tab on a middle item takes the items after it along as its own list", opts, () => {
  const root = parse(MIDDLE);
  const out = written(outdent(S, root, MIDDLE, nodeWith(root, MIDDLE, "li", "{b}").id), "li", "b");
  assert.equal(out, "\\ul{\n  \\li{one\n    \\ul{\n      \\li{a}\n    }\n  }\n  \\li{b\n    \\ul{\n      \\li{c}\n      \\li{d}\n    }\n  }\n  \\li{two}\n}\n");
});

test("Shift+Tab on the first item of a nested list takes the list's other items and the list goes", opts, () => {
  const root = parse(MIDDLE);
  const out = written(outdent(S, root, MIDDLE, nodeWith(root, MIDDLE, "li", "{a}").id), "li", "a");
  assert.equal(out, "\\ul{\n  \\li{one}\n  \\li{a\n    \\ul{\n      \\li{b}\n      \\li{c}\n      \\li{d}\n    }\n  }\n  \\li{two}\n}\n");
});

test("Shift+Tab on a middle item that has a list of its own adds the items after it to that list", opts, () => {
  const src = "\\ul{\n  \\li{one\n    \\ul{\n      \\li{a}\n      \\li{b\n        \\ul{\n          \\li{x}\n        }\n      }\n      \\li{c}\n    }\n  }\n}\n";
  const root = parse(src);
  const out = written(outdent(S, root, src, nodeWith(root, src, "li", "{b").id), "li", "b");
  assert.equal(out, "\\ul{\n  \\li{one\n    \\ul{\n      \\li{a}\n    }\n  }\n  \\li{b\n    \\ul{\n      \\li{x}\n      \\li{c}\n    }\n  }\n}\n");
});

test("Shift+Tab on a middle item is refused when text follows the list in its item", opts, () => {
  const src = "\\ul{\n  \\li{one\n    \\ul{\n      \\li{a}\n      \\li{b}\n    }\n    after\n  }\n}\n";
  const root = parse(src);
  assert.equal(outdent(S, root, src, nodeWith(root, src, "li", "{a}").id).result.ok, false);
});

test("Tab on an item with items after it, then Shift+Tab, gives the source back", opts, () => {
  const src = "\\ul{\n  \\li{one}\n  \\li{two}\n  \\li{three}\n}\n";
  const root = parse(src);
  const once = indent(S, root, src, nodeWith(root, src, "li", "two").id);
  assert.ok(once.result.ok);
  const nested = once.result.source;
  const back = outdent(S, parse(nested), nested, once.focus!);
  assert.ok(back.result.ok);
  assert.equal(back.result.source, src);
});

test("Tab joins the numbered list the item above ends with", opts, () => {
  const src = "\\ul{\n  \\li{one\n    \\ol{\n      \\li{a}\n    }\n  }\n  \\li{two}\n}\n";
  const root = parse(src);
  const out = written(indent(S, root, src, nodeWith(root, src, "li", "two").id), "li", "two");
  assert.ok(out.includes("      \\li{a}\n      \\li{two}\n    }"), out);
});
