/**
 * Tests for the glob walk (fs.ts): symlinks to directories are followed, a
 * link back to an ancestor is not, and a dangling link is still a file. A
 * write is atomic.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { makeGlob, write } from "../fs";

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

test("write is whole or not at all: a reader during rewrites never sees a torn file, and no temporary is left", async () => {
  await withTree(() => {}, async (root) => {
    const target = path.join(root, "out", "map.json");
    // Big enough that a truncate-then-write is visibly in progress to a concurrent reader.
    const payload = (n: number): string => JSON.stringify({ n, pad: "x".repeat(2_000_000) });
    await write(target, payload(0));
    let writing = true;
    let torn = 0;
    let reads = 0;
    const reader = (async () => {
      while (writing) {
        const text = await readFile(target, "utf-8");
        reads += 1;
        try { JSON.parse(text); } catch { torn += 1; }
      }
    })();
    // In a finally: a write that throws must still stop the reader, or the test hangs instead of failing.
    try {
      for (let n = 1; n <= 40; n += 1) await write(target, payload(n));
    } finally {
      writing = false;
      await reader;
    }
    assert.ok(reads > 0, "the reader ran");
    assert.equal(torn, 0, `${torn} of ${reads} reads saw a torn file`);
    assert.deepEqual(readdirSync(path.dirname(target)), ["map.json"]);
  });
});
