import test from "node:test";
import assert from "node:assert/strict";

import { folded, pathsToRoot, type GraphData } from "../breadcrumb-path";

const graph = (edges: readonly (readonly [string, string])[], other: readonly (readonly [string, string])[] = []): GraphData => ({
  nodes: [],
  edges: [
    ...edges.map(([source, target]) => ({ source, target, type: "transclude" })),
    ...other.map(([source, target]) => ({ source, target, type: "link" })),
  ],
});

test("a chain is listed from the root down to the page's parent", () => {
  assert.deepEqual(pathsToRoot(graph([["root", "ch"], ["ch", "sec"], ["sec", "page"]]), "page"), [["root", "ch", "sec"]]);
});

test("a page no tree includes has no path", () => {
  assert.deepEqual(pathsToRoot(graph([["a", "b"]]), "page"), []);
});

test("only transclusions count, not links", () => {
  assert.deepEqual(pathsToRoot(graph([["root", "page"]], [["other", "page"], ["x", "root"]]), "page"), [["root"]]);
});

test("every route up is a path, shortest first, then in edge order", () => {
  const data = graph([["root", "long"], ["long", "mid"], ["mid", "page"], ["root", "short"], ["short", "page"], ["top2", "mid"]]);
  assert.deepEqual(pathsToRoot(data, "page"), [["top2", "mid"], ["root", "short"], ["root", "long", "mid"]]);
});

test("a cycle is cut where it would revisit a tree", () => {
  // a and b include each other; both lead nowhere else, so each path stops before the repeat.
  assert.deepEqual(pathsToRoot(graph([["a", "b"], ["b", "a"], ["b", "page"]]), "page"), [["a", "b"]]);
  // The page itself is never its own ancestor.
  assert.deepEqual(pathsToRoot(graph([["page", "p"], ["p", "page"]]), "page"), [["p"]]);
});

test("the number of paths is capped", () => {
  const edges = Array.from({ length: 30 }, (_, i): [string, string] => [`t${String(i)}`, "page"]);
  assert.equal(pathsToRoot(graph(edges), "page", 5).length, 5);
});

test("a duplicated edge gives one path", () => {
  assert.deepEqual(pathsToRoot(graph([["root", "page"], ["root", "page"]]), "page"), [["root"]]);
});

test("a short path is shown whole; a long one keeps two crumbs at each end around one fold", () => {
  assert.deepEqual(folded(["a", "b", "c", "d", "e"]), [{ crumb: "a" }, { crumb: "b" }, { crumb: "c" }, { crumb: "d" }, { crumb: "e" }]);
  assert.deepEqual(folded(["a", "b", "c", "d", "e", "f", "g"]), [{ crumb: "a" }, { crumb: "b" }, { fold: ["c", "d", "e"] }, { crumb: "f" }, { crumb: "g" }]);
});
