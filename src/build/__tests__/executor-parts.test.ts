/**
 * Parts (src/build/executor.ts): the executor times a stage's cache check,
 * each ctx.exec call and each ctx.time step, and reports them as `part` events
 * from one place, so no stage times its own process calls.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { runRegistry } from "../executor";
import type { BuildEvent, StagePart } from "../build-run";
import type { Stage } from "../types";

const scratch = (): string => {
  const dir = path.join(process.cwd(), ".scratch", "executor-test");
  mkdirSync(dir, { recursive: true });
  return mkdtempSync(path.join(dir, "parts-"));
};

const partsOf = async (stage: Stage): Promise<{ parts: StagePart[]; events: BuildEvent[] }> => {
  const root = scratch();
  try {
    const events: BuildEvent[] = [];
    await runRegistry(root, [stage], { onEvent: (e) => { events.push(e); } });
    return { events, parts: events.flatMap((e) => (e.type === "part" && e.name === stage.name ? [e.part] : [])) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

/** A new cache key each call, so the stage is never cached. */
let keys = 0;
const freshKey = (): Promise<string> => {
  keys += 1;
  return Promise.resolve(String(keys));
};

const base = { name: "forester", dependsOn: [], inputs: [], outputs: [], cacheKey: freshKey } as const;

test("a ctx.exec call is a tool part labelled by command and first argument; ctx.time is a phase part", async () => {
  const { parts } = await partsOf({
    ...base,
    run: async (ctx) => {
      await ctx.exec("node", ["--eval", "0"]);
      await ctx.exec("node", ["-p", "1"]);
      await ctx.time("tidy", () => Promise.resolve());
    },
  });
  assert.deepEqual(parts.map((p) => [p.kind, p.label]), [["phase", "cache check"], ["tool", "node 0"], ["tool", "node 1"], ["phase", "tidy"]]);
  assert.ok(parts.every((p) => Number.isInteger(p.durationMs) && p.durationMs >= 0));
});

test("a part is reported before its stage ends, also when the step throws", async () => {
  const { events, parts } = await partsOf({
    ...base,
    run: async (ctx) => {
      await ctx.time("doomed", () => Promise.reject(new Error("boom")));
    },
  });
  assert.ok(parts.some((p) => p.label === "doomed"));
  const at = (pred: (e: BuildEvent) => boolean): number => events.findIndex(pred);
  assert.ok(at((e) => e.type === "part" && e.part.label === "doomed") < at((e) => e.type === "end"));
  assert.ok(events.some((e) => e.type === "end" && e.outcome === "failed"));
});
