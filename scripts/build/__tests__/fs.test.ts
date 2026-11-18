/**
 * Tests for the glob walk (fs.ts): symlinks to directories are followed, a
 * link back to an ancestor is not, and a dangling link is still a file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { makeGlob } from "../fs";

const withTree = async (build: (root: string) => void, run: (root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(path.join(tmpdir(), "fs-walk-"));
  try {
    build(root);
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const relative = (root: string, found: readonly string[]): string[] =>
  found.map((f) => path.relative(root, f).split(path.sep).join("/"));

test("walk follows a symlink to a directory", async () => {
  await withTree(
    (root) => {
      mkdirSync(path.join(root, "real"));
      writeFileSync(path.join(root, "real", "a.tree"), "");
      mkdirSync(path.join(root, "trees"));
      symlinkSync(path.join(root, "real"), path.join(root, "trees", "linked"));
    },
    async (root) => {
      assert.deepEqual(relative(root, await makeGlob(root)(["trees/**/*.tree"])), ["trees/linked/a.tree"]);
    },
  );
});

test("walk skips a symlink that points back at an ancestor", async () => {
  await withTree(
    (root) => {
      mkdirSync(path.join(root, "trees", "sub"), { recursive: true });
      writeFileSync(path.join(root, "trees", "sub", "a.tree"), "");
      symlinkSync(path.join(root, "trees"), path.join(root, "trees", "sub", "loop"));
    },
    async (root) => {
      assert.deepEqual(relative(root, await makeGlob(root)(["trees/**/*.tree"])), ["trees/sub/a.tree"]);
    },
  );
});

test("walk yields a dangling symlink as a file instead of failing", async () => {
  await withTree(
    (root) => {
      mkdirSync(path.join(root, "trees"));
      symlinkSync(path.join(root, "missing.tree"), path.join(root, "trees", "gone.tree"));
    },
    async (root) => {
      assert.deepEqual(relative(root, await makeGlob(root)(["trees/**/*.tree"])), ["trees/gone.tree"]);
    },
  );
});
