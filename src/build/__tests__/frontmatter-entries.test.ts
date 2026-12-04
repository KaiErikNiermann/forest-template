/**
 * A section's other frontmatter (src/build/prose/frontmatter-entries.ts), on
 * forester's parse: which entries are read, that an edit, an addition and a removal
 * each write only their bytes and parse back as written, and what is refused.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EditResult } from "../prose/editor";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { addEntry, readEntries, setEntry } from "../prose/frontmatter-entries";
import { hasForester, parseWithForester } from "./forester-syntax";

const opts = { skip: !hasForester };
const parse = (src: string) => parseWithForester(S, [src], "frontmatter-entries")[0]!;

const TREE = String.raw`\title{T}
\taxon{Theorem}
\date{2026-11-28}
\author{kai}
\tag{logic}
\meta{external}{https://x.org}
\meta{style:width}{wide}
\import{base-macros}

\p{Body.}

\subtree[sub-1]{
  \title{Sub}
  \p{x}
}
`;

/** The new source, checked to parse with the entries read back as `expected`. */
const written = (out: EditResult, id: string, expected: string[]): string => {
  assert.ok(out.ok, out.ok ? "" : out.reason);
  const entries = readEntries(parse(out.source), out.source, id)!;
  assert.deepEqual(entries.map((e) => `${e.command}${e.key === null ? "" : `:${e.key}`}=${e.value}`), expected);
  return out.source;
};

test("entries are read in source order; style metas, the title and the taxon are not among them", opts, () => {
  const root = parse(TREE);
  assert.deepEqual(readEntries(root, TREE, "r")!.map((e) => [e.command, e.key, e.value]), [
    ["date", null, "2026-11-28"], ["author", null, "kai"], ["tag", null, "logic"], ["meta", "external", "https://x.org"], ["import", null, "base-macros"],
  ]);
});

test("editing an entry replaces its value and nothing else; an empty value removes its line", opts, () => {
  const root = parse(TREE);
  const tag = readEntries(root, TREE, "r")!.find((e) => e.command === "tag")!;
  const edited = written(setEntry(root, TREE, "r", tag.id, "proof theory"), "r", ["date=2026-11-28", "author=kai", "tag=proof theory", "meta:external=https://x.org", "import=base-macros"]);
  assert.equal(edited, TREE.replace(String.raw`\tag{logic}`, String.raw`\tag{proof theory}`));
  const removed = written(setEntry(root, TREE, "r", tag.id, ""), "r", ["date=2026-11-28", "author=kai", "meta:external=https://x.org", "import=base-macros"]);
  assert.equal(removed, TREE.replace("\\tag{logic}\n", ""));
});

test("an addition goes after the last of its command, else after the frontmatter, in a subtree at its indentation", opts, () => {
  const root = parse(TREE);
  const author = written(addEntry(S, root, TREE, "r", "author", "someone"), "r", ["date=2026-11-28", "author=kai", "author=someone", "tag=logic", "meta:external=https://x.org", "import=base-macros"]);
  assert.equal(author, TREE.replace("\\author{kai}\n", "\\author{kai}\n\\author{someone}\n"));
  const sub = readEntries(root, TREE, "r.9");
  assert.deepEqual(sub, []);
  const added = addEntry(S, root, TREE, "r.9", "meta", "https://y.org", "source");
  assert.ok(added.ok);
  assert.ok(added.source.includes("  \\title{Sub}\n  \\meta{source}{https://y.org}\n  \\p{x}"), added.source);
});

test("values are checked by command: addresses, dates, meta keys; one date per section", opts, () => {
  const root = parse(TREE);
  const reason = (out: EditResult): string => (out.ok ? "" : out.reason);
  assert.match(reason(addEntry(S, root, TREE, "r", "author", "not an address")), /not a tree address/);
  assert.match(reason(addEntry(S, root, TREE, "r", "parent", "0001 x")), /not a tree address/);
  assert.match(reason(addEntry(S, root, TREE, "r", "date", "2026-11-30")), /has a date already/);
  assert.match(reason(addEntry(S, root, TREE, "r.9", "date", "yesterday")), /not a date/);
  assert.match(reason(addEntry(S, root, TREE, "r", "meta", "x", "bad key")), /meta key/);
  assert.match(reason(addEntry(S, root, TREE, "r", "meta", "x", "style:width")), /style panel/);
  assert.match(reason(addEntry(S, root, TREE, "r", "tag", "50% off")), /comment/);
  assert.ok(addEntry(S, root, TREE, "r.9", "date", "2026-11-28T09:30:00Z").ok);
});
