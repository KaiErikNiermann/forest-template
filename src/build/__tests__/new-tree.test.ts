import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { after, test } from "node:test";
import { planNewTree, writeNewTree } from "../new-tree";
import { scratchDir } from "./scratch";

const root = scratchDir("new-tree-");
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(path.join(root, "trees"));
writeFileSync(path.join(root, "forest.toml"), '[forest]\ntrees = ["trees"]\n');
writeFileSync(path.join(root, "trees", "0001.tree"), "\\taxon{Theorem}\n\\title{One}\n\\subtree[0002]{\\title{Two}}\n");
const now = new Date("2026-11-28T12:00:00Z");

test("a new tree takes the next free address, past inline subtrees, and the forest's spelling of its taxon", async () => {
  const tree = await planNewTree(root, "thm: Cantor's theorem", now);
  assert.equal(tree.address, "0003");
  assert.equal(tree.file, "trees/0003.tree");
  assert.equal(tree.content, "\\date{2026-11-28T12:00:00Z}\n\n\\import{base-macros}\n\n\\taxon{Theorem}\n\\title{Cantor's theorem}\n\n");
});

test("a bare title has no taxon; a taxon no tree uses is kept as parsed", async () => {
  assert.doesNotMatch((await planNewTree(root, "Just a title", now)).content, /\\taxon/);
  assert.match((await planNewTree(root, "lem: L", now)).content, /\\taxon\{lemma\}/);
});

test("writing never overwrites a file already there", async () => {
  const tree = await planNewTree(root, "T", now);
  await writeNewTree(root, tree);
  assert.equal(readFileSync(path.join(root, tree.file), "utf8"), tree.content);
  await assert.rejects(writeNewTree(root, { ...tree, content: "other" }), /EEXIST/);
});
