/**
 * Tests for pruning the pages forester no longer produces: a removed tree or
 * inline subtree must lose its output folder, and nothing that is not a tree
 * page (graph, flow pages, assets) may go with it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { producedAddresses, pruneStalePages } from "../stages/forester";

const page = (notes: string, addr: string): void => {
  mkdirSync(path.join(notes, addr), { recursive: true });
  const xml = path.join(notes, addr, "index.xml");
  writeFileSync(xml, `<tree>${addr}</tree>`);
  writeFileSync(path.join(notes, addr, "index.html"), "<html></html>");
  // An old file time: a live page forester did not rewrite looks like this, and must stay.
  const t = new Date(Date.now() - 100_000_000);
  utimesSync(xml, t, t);
};

const withNotes = async (run: (notes: string, root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(path.join(tmpdir(), "forester-prune-"));
  try {
    await run(path.join(root, "notes"), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("a page forester does not produce is removed; produced pages and non-pages stay", () =>
  withNotes(async (notes) => {
    page(notes, "0001");
    page(notes, "gutter-next");
    mkdirSync(path.join(notes, "graph"), { recursive: true });
    writeFileSync(path.join(notes, "graph", "index.html"), "graph");
    writeFileSync(path.join(notes, "abc.svg"), "<svg/>");

    assert.deepEqual(await pruneStalePages(notes, new Set(["0001"])), ["gutter-next"]);
    assert.equal(existsSync(path.join(notes, "gutter-next")), false);
    for (const kept of ["0001/index.xml", "graph/index.html", "abc.svg"]) {
      assert.equal(existsSync(path.join(notes, kept)), true, kept);
    }
  }));

test("a first build, with no output yet, removes nothing", () =>
  withNotes(async (notes) => {
    assert.deepEqual(await pruneStalePages(notes, new Set(["0001"])), []);
  }));

test("forester's build lists tree files and inline subtrees in forest.json, which prune reads", () =>
  withNotes(async (_notes, root) => {
    mkdirSync(path.join(root, "trees"));
    writeFileSync(path.join(root, "forest.toml"), '[forest]\ntrees = ["trees"]\nhome = "0001"\nurl = "http://localhost/notes/"\n');
    writeFileSync(path.join(root, "trees", "0001.tree"), "\\title{one}\n\\subtree[inner]{\\title{inner}}\n");
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- forester is expected on PATH, as for the build
    execFileSync("forester", ["build", "--no-theme", "forest.toml"], { cwd: root, stdio: "ignore" });
    const produced = await producedAddresses(path.join(root, "output", "notes"));
    assert.deepEqual([...(produced ?? [])].sort(), ["0001", "inner"]);
  }));

test("without a usable forest.json nothing counts as produced, so nothing is pruned", () =>
  withNotes(async (notes) => {
    page(notes, "0001");
    assert.equal(await producedAddresses(notes), null);
    writeFileSync(path.join(notes, "forest.json"), "[]");
    assert.equal(await producedAddresses(notes), null);
    writeFileSync(path.join(notes, "forest.json"), "{not json");
    assert.equal(await producedAddresses(notes), null);
  }));
