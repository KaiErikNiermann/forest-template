/**
 * Scheduling (scripts/build/executor.ts): a stage starts as soon as the stages
 * it depends on are final, not when an unrelated slower stage of the same
 * "round" is; a background stage starts only once every foreground stage is
 * final, so the page stages do not share the build's thread with it.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { runRegistry } from "../executor";
import type { BuildEvent } from "../build-run";
import type { Stage, StageName } from "../types";

const scratch = (): string => {
  const dir = path.join(process.cwd(), ".scratch", "executor-test");
  mkdirSync(dir, { recursive: true });
  return mkdtempSync(path.join(dir, "schedule-"));
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** A new cache key each call, so the stage is never cached. */
let keys = 0;
const freshKey = (): Promise<string> => {
  keys += 1;
  return Promise.resolve(String(keys));
};

/** A stage that takes `ms` and is never cached. */
const stage = (name: StageName, ms: number, dependsOn: readonly StageName[] = [], background = false): Stage => ({
  name, dependsOn, inputs: [], outputs: [], ...(background ? { background: true } : {}),
  cacheKey: freshKey,
  run: () => sleep(ms),
});

test("a stage starts when its own dependencies are done; a background stage after every foreground one", async () => {
  const root = scratch();
  try {
    const log: string[] = [];
    await runRegistry(root, [
      stage("verso", 300),
      stage("forester", 20),
      stage("xslt", 20, ["forester"]),
      stage("graph-data", 10, [], true),
    ], {
      onEvent: (e: BuildEvent) => { if (e.type === "start" || e.type === "end") log.push(`${e.type}:${e.name}`); },
    });
    const at = (entry: string): number => log.indexOf(entry);
    assert.ok(at("start:xslt") < at("end:verso"), `xslt started before the unrelated verso ended: ${log.join(" ")}`);
    for (const fg of ["verso", "forester", "xslt"]) {
      assert.ok(at(`end:${fg}`) < at("start:graph-data"), `graph-data started after ${fg} ended: ${log.join(" ")}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
