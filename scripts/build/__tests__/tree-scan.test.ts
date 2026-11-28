/** scripts/build/tree-scan.ts: subtree ownership and what is blanked, verbatim spans included. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerAt, scanSource } from "../tree-scan";

test("a % inside a raw group does not swallow its closing brace or the subtree's", () => {
  const src = String.raw`\subtree[00AA]{\texfig!{ 50% done }} \ref{after}`;
  const scan = scanSource(src, "file");
  assert.equal(ownerAt(scan.spans, src.indexOf(String.raw`\ref{after}`), "unowned"), "file", "the link after the subtree belongs to the file");
  assert.deepEqual(scan.decls.map((d) => d.id), ["00AA"]);
});

test(String.raw`raw groups, \startverb bodies and fences are blanked, links outside them are kept`, () => {
  const src = String.raw`!{\ref{a}} \startverb \ref{b} \stopverb ` + "```\\ref{c}``` " + String.raw`\ref{d}`;
  const { masked } = scanSource(src, "file");
  assert.equal(masked.length, src.length, "offsets are preserved");
  assert.ok(!/\\ref\{[abc]\}/.test(masked));
  assert.ok(masked.includes(String.raw`\ref{d}`));
});

test("an escaped bang is not a raw group", () => {
  const src = String.raw`\!{\ref{x}}`;
  assert.ok(scanSource(src, "file").masked.includes(String.raw`\ref{x}`));
});
