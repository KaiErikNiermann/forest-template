import assert from "node:assert/strict";
import { test } from "node:test";
import {
  braceDelta,
  findFrontmatterCommand,
  frontmatterInsertIndex,
  scanFrontmatter,
  setStyleMeta,
  setStyleMetaInSubtree,
  subtreeBodyLines,
} from "../frontmatter";

const lines = (s: string): string[] => s.replace(/^\n/, "").split("\n");

// A tree whose style meta the formatter has reflowed across three lines — the
// shape that used to end the frontmatter region at `width=86`.
const FORMATTED = lines(String.raw`
\date{2026-03-27T16:05:51Z}

\import{base-macros}

\taxon{Blog}

\title{A quick refresher on foundational probability}
\meta{style:tbl-17syxjo}{
  width=86
}

\transclude{009k}
`);

test("braceDelta ignores escaped braces and % comments", () => {
  assert.equal(braceDelta(String.raw`\meta{style:x}{width=86}`), 0);
  assert.equal(braceDelta(String.raw`\meta{style:x}{`), 1);
  assert.equal(braceDelta("}"), -1);
  assert.equal(braceDelta(String.raw`\p{ \{ literal \} }`), 0);
  assert.equal(braceDelta(String.raw`\title{x} % a { comment`), 0);
  assert.equal(braceDelta(String.raw`\title{x} \% not a comment {`), 1);
});

test("frontmatter region spans a reflowed command's continuation lines", () => {
  const region = scanFrontmatter(FORMATTED);
  assert.equal(FORMATTED[region.end], String.raw`\transclude{009k}`);
  assert.deepEqual(
    region.commands.map((c) => [c.start, c.end]),
    [[0, 0], [2, 2], [4, 4], [6, 6], [7, 9]],
  );
});

test("a continuation line is not itself a command", () => {
  // `style:b` sits inside `style:a`'s argument, so it is that argument's text —
  // matching it would let a writeback edit a nested, non-frontmatter meta.
  const src = lines(String.raw`
\meta{style:a}{
\meta{style:b}{width=1}
}
\title{t}
`);
  const region = scanFrontmatter(src);
  assert.deepEqual(region.commands.map((c) => [c.start, c.end]), [[0, 2], [3, 3]]);
  assert.equal(findFrontmatterCommand(src, region, /style:b/), null);
  assert.deepEqual(findFrontmatterCommand(src, region, /style:a/), { start: 0, end: 2 });
});

test("insert lands after a reflowed meta, never inside its braces", () => {
  const src = [...FORMATTED];
  const { action } = setStyleMeta(src, "fig-401q2z", "width=99");
  assert.equal(action, "inserted");
  assert.deepEqual(src.slice(7, 11), [
    String.raw`\meta{style:tbl-17syxjo}{`,
    "  width=86",
    "}",
    String.raw`\meta{style:fig-401q2z}{width=99}`,
  ]);
  // The regression: forester rejects a \meta nested in another command's body.
  assert.equal(scanFrontmatter(src).commands.at(-1)?.start, 10);
});

test("replacing a reflowed meta rewrites the whole span", () => {
  const src = [...FORMATTED];
  assert.equal(setStyleMeta(src, "tbl-17syxjo", "width=42").action, "replaced");
  assert.deepEqual(src.slice(6, 9), [
    String.raw`\title{A quick refresher on foundational probability}`,
    String.raw`\meta{style:tbl-17syxjo}{width=42}`,
    "",
  ]);
  assert.ok(!src.includes("  width=86"), "the old value is not left behind");
});

test("removing a reflowed meta removes the whole span", () => {
  const src = [...FORMATTED];
  assert.equal(setStyleMeta(src, "tbl-17syxjo", "").action, "removed");
  assert.ok(!src.some((l) => l.includes("style:tbl-17syxjo")));
  assert.ok(!src.includes("  width=86"));
  assert.ok(!src.includes("}"));
});

test("single-line metas still round-trip", () => {
  const src = lines(String.raw`
\title{t}
\meta{style:tbl-a}{width=86}

body
`);
  assert.equal(setStyleMeta(src, "tbl-a", "width=90").action, "replaced");
  assert.equal(src[1], String.raw`\meta{style:tbl-a}{width=90}`);
  assert.equal(setStyleMeta(src, "tbl-b", "align=center").action, "inserted");
  assert.equal(src[2], String.raw`\meta{style:tbl-b}{align=center}`);
  assert.equal(setStyleMeta(src, "tbl-b", "").action, "removed");
  assert.equal(setStyleMeta(src, "tbl-b", "").action, "noop");
  assert.equal(src[2], "");
});

test("a style meta inside body content is never matched", () => {
  const src = lines(String.raw`
\title{t}

\p{
  \meta{style:tbl-a}{width=1}
}
`);
  const before = [...src];
  assert.equal(setStyleMeta(src, "tbl-a", "").action, "noop");
  assert.deepEqual(src, before);
});

test("artifact metas stay grouped, spanning a reflowed one", () => {
  const src = lines(String.raw`
\title{t}
\meta{artifact-file:a.png}{
  \route-asset{assets/x/a.png}
}
\taxon{Blog}

body
`);
  assert.equal(frontmatterInsertIndex(src), 4);
});

test("unbalanced braces fall back to the line-based region", () => {
  const src = lines(String.raw`
\title{t}
\meta{style:tbl-a}{
`);
  const region = scanFrontmatter(src);
  assert.equal(region.end, src.length); // blanks included, as in the line-based scan
  assert.deepEqual(region.commands.map((c) => [c.start, c.end]), [[0, 0], [1, 1]]);
  // Degraded, but still safe: the insert stays above the unclosed command's body.
  assert.equal(frontmatterInsertIndex(src), 2);
});

// A file tree holding an inline subtree that owns a styled table. A style meta
// written into the FILE's frontmatter reaches the file's page and not the
// subtree's own, so the writeback has to land inside the \subtree body.
const WITH_SUBTREE = lines(String.raw`
\import{base-macros}

\title{A quick refresher on foundational probability}
\meta{style:tbl-file}{width=86}

\subtree[00MY]{
  \taxon{Example}
  \title{One spinner}

  \p{
    A table follows.
  }
}

\subtree[00MZ]{
  \title{After}
}
`);

test("a subtree's body range excludes its opener and closer lines", () => {
  const body = subtreeBodyLines(WITH_SUBTREE, "00MY");
  assert.deepEqual(body, { start: 6, end: 12 });
  assert.equal(WITH_SUBTREE[body.start], String.raw`  \taxon{Example}`);
  assert.equal(WITH_SUBTREE[body.end], "}");
});

test("a style meta lands in the subtree's frontmatter, indented, not the file's", () => {
  const src = [...WITH_SUBTREE];
  assert.equal(setStyleMetaInSubtree(src, "00MY", "tbl-x", "cols=10,20")?.action, "inserted");
  assert.equal(src[8], String.raw`  \meta{style:tbl-x}{cols=10,20}`);
  // The file's own frontmatter is untouched, and so is the sibling subtree.
  assert.equal(src[3], String.raw`\meta{style:tbl-file}{width=86}`);
  assert.equal(src.filter((l) => l.includes("style:tbl-x")).length, 1);

  assert.equal(setStyleMetaInSubtree(src, "00MY", "tbl-x", "cols=30,40")?.action, "replaced");
  assert.equal(src[8], String.raw`  \meta{style:tbl-x}{cols=30,40}`);
  assert.equal(setStyleMetaInSubtree(src, "00MY", "tbl-x", "")?.action, "removed");
  assert.equal(src.some((l) => l.includes("style:tbl-x")), false);
});

test("a style meta never leaks out of the subtree it was written for", () => {
  const src = [...WITH_SUBTREE];
  setStyleMetaInSubtree(src, "00MZ", "tbl-z", "width=50");
  const zBody = subtreeBodyLines(src, "00MZ")!;
  assert.ok(src.slice(zBody.start, zBody.end).some((l) => l.includes("style:tbl-z")));
  const yBody = subtreeBodyLines(src, "00MY")!;
  assert.equal(src.slice(yBody.start, yBody.end).some((l) => l.includes("style:tbl-z")), false);
});

test("an unknown or unsplittable subtree is reported rather than written elsewhere", () => {
  const src = [...WITH_SUBTREE];
  const before = [...src];
  assert.equal(setStyleMetaInSubtree(src, "00XX", "tbl-x", "width=50"), null);
  assert.deepEqual(src, before);

  const oneLine = lines(String.raw`
\title{t}

\subtree[00AA]{\title{inline}}
`);
  assert.equal(subtreeBodyLines(oneLine, "00AA"), null);
  assert.equal(setStyleMetaInSubtree(oneLine, "00AA", "tbl-x", "width=50"), null);
});

test("subtree boundaries survive braces in comments and verbatim blocks", () => {
  const src = lines(String.raw`
\title{t}

\subtree[00AA]{
  \title{a}
  \p{
    % a stray { in a comment
    \startverb } { \stopverb
  }
}

\subtree[00BB]{
  \title{b}
}
`);
  const a = subtreeBodyLines(src, "00AA")!;
  assert.equal(src[a.end], "}");
  assert.equal(a.end, 8);
  assert.equal(setStyleMetaInSubtree(src, "00AA", "tbl-x", "width=50")?.action, "inserted");
  assert.equal(src[4], String.raw`  \meta{style:tbl-x}{width=50}`);
});
