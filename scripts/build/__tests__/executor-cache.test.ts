/**
 * The build cache (scripts/build/executor.ts) never marks a stage done for
 * inputs it did not read: an input written while the stage runs (a tree saved
 * from the page mid-build) makes the next build run the stage again, custom
 * cache key or not.
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { runRegistry } from "../executor";
import type { Stage } from "../types";

const scratch = (): string => {
  const dir = path.join(process.cwd(), ".scratch", "executor-test");
  mkdirSync(dir, { recursive: true });
  return mkdtempSync(path.join(dir, "run-"));
};

for (const keyed of [true, false]) {
  test(`an input written while the stage runs is built next time (${keyed ? "custom cache key" : "input hash"})`, async () => {
    const root = scratch();
    try {
      const input = path.join(root, "trees", "a.tree");
      mkdirSync(path.dirname(input), { recursive: true });
      writeFileSync(input, "first");
      let runs = 0;
      const stage: Stage<"forester"> = {
        name: "forester",
        dependsOn: [],
        inputs: ["trees/**/*.tree"],
        outputs: ["output/out.txt"],
        ...(keyed ? { cacheKey: async () => createHash("sha256").update(await readFile(input)).digest("hex") } : {}),
        run: async () => {
          runs += 1;
          const read = await readFile(input, "utf8");
          // Another writer saves the tree after the stage read it.
          if (runs === 1) await writeFile(input, "second");
          mkdirSync(path.join(root, "output"), { recursive: true });
          writeFileSync(path.join(root, "output", "out.txt"), read);
        },
      };
      await runRegistry(root, [stage]);
      assert.equal(readFileSync(path.join(root, "output", "out.txt"), "utf8"), "first");
      const second = await runRegistry(root, [stage]);
      assert.equal(second.outcomes[0]?.kind, "ran", "the stage ran again for the input it had not read");
      assert.equal(readFileSync(path.join(root, "output", "out.txt"), "utf8"), "second");
      const third = await runRegistry(root, [stage]);
      assert.equal(third.outcomes[0]?.kind, "cached", "and then it is up to date");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
