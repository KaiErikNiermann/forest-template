/**
 * Tests for graph edge attribution — the rule that a link belongs to the
 * innermost `\subtree` enclosing it, not to every tree in the file.
 * Run: `pnpm exec tsx --test scripts/build/graph/__tests__/edges.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { attributeEdges, dedupeEdges, edgesInSource } from "../edges";

const NODES = new Set(["F", "A", "B", "X", "Y", "Z"]);
const isNode = (id: string): boolean => NODES.has(id);
const pairs = (src: string, fileId = "F"): string[] =>
  edgesInSource(src, fileId, isNode).map((e) => `${e.source}->${e.target}:${e.type}`);

test("a link inside a subtree belongs to that subtree, not to its siblings", () => {
  const src = [
    String.raw`\subtree[A]{`,
    String.raw`  see \ref{X}`,
    "}",
    String.raw`\subtree[B]{`,
    String.raw`  see \ref{Y}`,
    "}",
  ].join("\n");
  assert.deepEqual(pairs(src).sort(), ["A->X:ref", "B->Y:ref"]);
});

test("links outside every subtree belong to the file tree", () => {
  const src = [
    String.raw`\import{X}`,
    String.raw`\subtree[A]{ \ref{Y} }`,
    String.raw`\transclude{Z}`,
  ].join("\n");
  assert.deepEqual(pairs(src).sort(), ["A->Y:ref", "F->X:import", "F->Z:transclude"]);
});

test("nesting attributes to the innermost subtree", () => {
  const src = String.raw`\subtree[A]{ \ref{X} \subtree[B]{ \ref{Y} } \ref{Z} }`;
  assert.deepEqual(pairs(src).sort(), ["A->X:ref", "A->Z:ref", "B->Y:ref"]);
});

test("braces in the body do not close the subtree early", () => {
  // The `#{…}` math and the `\p{…}` group both nest; Z is still inside A.
  const src = String.raw`\subtree[A]{ \p{ #{x \in \{1\}} } \ref{Z} }` + "\n" + String.raw`\ref{X}`;
  assert.deepEqual(pairs(src).sort(), ["A->Z:ref", "F->X:ref"]);
});

test("commented-out links are ignored, and a comment's brace is not structure", () => {
  const src = [
    String.raw`\subtree[A]{`,
    String.raw`  % \ref{X} and a stray { brace`,
    String.raw`  \ref{Y} % trailing \ref{Z}`,
    "}",
    String.raw`\ref{X}`,
  ].join("\n");
  assert.deepEqual(pairs(src).sort(), ["A->Y:ref", "F->X:ref"]);
});

test("a verbatim body contributes no links and no brace depth", () => {
  const src = [
    String.raw`\subtree[A]{`,
    String.raw`  \startverb { \ref{X} \stopverb`,
    String.raw`  \ref{Y}`,
    "}",
    String.raw`\ref{Z}`,
  ].join("\n");
  assert.deepEqual(pairs(src).sort(), ["A->Y:ref", "F->Z:ref"]);
});

test("markdown and wiki links count, unknown targets and self-links do not", () => {
  const src = String.raw`\subtree[A]{ [text](X) [[Y]] [gone](nosuch) \ref{A} }`;
  assert.deepEqual(pairs(src).sort(), ["A->X:ref", "A->Y:ref"]);
});

test("repeats collapse into one weighted edge", () => {
  const src = String.raw`\subtree[A]{ \ref{X} \ref{X} [again](X) \ref{Y} }`;
  const deduped = dedupeEdges(edgesInSource(src, "F", isNode));
  assert.deepEqual(
    deduped.map((e) => [e.source, e.target, e.weight]),
    [["A", "X", 3], ["A", "Y", 1]],
  );
});

test("attributeEdges reads each shared source once and keys off the basename", async () => {
  const reads: string[] = [];
  const sources: Record<string, string> = {
    "/forest/trees/F.tree": String.raw`\import{X}` + "\n" + String.raw`\subtree[A]{ \ref{Y} }`,
  };
  const edges = await attributeEdges(
    [
      { id: "F", sourcePath: "/forest/trees/F.tree" },
      { id: "A", sourcePath: "/forest/trees/F.tree" }, // inline subtree: same file
      { id: "X", sourcePath: "/forest/trees/X.tree" },
      { id: "Y", sourcePath: "/forest/trees/Y.tree" },
    ],
    (p) => {
      reads.push(p);
      return Promise.resolve(sources[p] ?? "");
    },
  );
  assert.equal(reads.filter((p) => p.endsWith("F.tree")).length, 1, "shared source read once");
  assert.deepEqual(
    edges.map((e) => `${e.source}->${e.target}`),
    ["A->Y", "F->X"],
  );
});

test("an unreadable source is skipped, not fatal", async () => {
  const edges = await attributeEdges(
    [{ id: "F", sourcePath: "/nope.tree" }, { id: "X", sourcePath: "/X.tree" }],
    (p) => (p === "/nope.tree" ? Promise.reject(new Error("ENOENT")) : Promise.resolve(String.raw`\ref{F}`)),
  );
  assert.deepEqual(edges.map((e) => `${e.source}->${e.target}`), ["X->F"]);
});
