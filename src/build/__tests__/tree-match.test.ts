import assert from "node:assert/strict";
import { test } from "node:test";
import { treeEntries } from "@forester/core";
import { matchTrees } from "../prose/tree-match";

const entries = treeEntries([
  { uri: "0001", title: "Measure spaces", taxon: "Definition" },
  { uri: "meas-0002", title: "Outer measure", taxon: "Definition" },
  { uri: "0003", title: "Carathéodory's theorem", taxon: "Theorem" },
  { uri: "notitle", title: null, taxon: null },
], 2);

test("every word must appear in the address, title or taxon", () => {
  assert.deepEqual(matchTrees(entries, "measure def").map((c) => c.id), ["0001", "meas-0002"]);
  assert.deepEqual(matchTrees(entries, "theorem").map((c) => c.id), ["0003"]);
  assert.deepEqual(matchTrees(entries, "nothing here"), []);
});

test("an exact address comes first, then address and title prefixes, then the server's order", () => {
  assert.deepEqual(matchTrees(entries, "meas").map((c) => c.id), ["meas-0002", "0001"]);
  assert.deepEqual(matchTrees(entries, "outer").map((c) => c.id), ["meas-0002"]);
  assert.deepEqual(matchTrees(entries, "0003").map((c) => c.id), ["0003"]);
});

test("an empty query lists every tree in order, up to the limit, with titles and taxa", () => {
  assert.deepEqual(matchTrees(entries, "").map((c) => c.id), ["0001", "meas-0002", "0003", "notitle"]);
  assert.equal(matchTrees(entries, "", 2).length, 2);
  assert.deepEqual(matchTrees(entries, "notitle")[0], { id: "notitle", title: "", taxon: "" });
  assert.deepEqual(matchTrees(entries, "0001")[0], { id: "0001", title: "Measure spaces", taxon: "Definition" });
});
