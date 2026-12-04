import assert from "node:assert/strict";
import { test } from "node:test";
import { applyBuildEvent, endRun, startRun, type BuildRun } from "../build-run";
import type { BuildEvent } from "../types";

const fold = (events: readonly BuildEvent[]): BuildRun =>
  events.reduce((run, event, i) => applyBuildEvent(run, event, 1000 + i), startRun(1000));

test("the rows are exactly the planned stages, in plan order", () => {
  const run = fold([{ type: "plan", stages: ["forester", "publish"] }]);
  assert.deepEqual(run.stages.map((r) => [r.name, r.status]), [["forester", "pending"], ["publish", "pending"]]);
});

test("a stage goes pending, running, then its outcome with its duration and reason", () => {
  const run = fold([
    { type: "plan", stages: ["forester", "publish", "graph-data"] },
    { type: "start", name: "forester" },
    { type: "part", name: "forester", part: { label: "cache check", kind: "phase", durationMs: 40 } },
    { type: "part", name: "forester", part: { label: "forester build", kind: "tool", durationMs: 2090 } },
    { type: "end", name: "forester", outcome: "ran", durationMs: 2140 },
    { type: "start", name: "publish" },
    { type: "end", name: "publish", outcome: "failed", durationMs: 30, detail: "subprocess failed" },
    { type: "end", name: "graph-data", outcome: "skipped", durationMs: 0, detail: "upstream-failed" },
    { type: "finish", durationMs: 2200, failed: 1 },
  ]);
  assert.deepEqual(run.stages, [
    {
      name: "forester", status: "ran", startedAt: 1001, durationMs: 2140, detail: null,
      parts: [{ label: "cache check", kind: "phase", durationMs: 40 }, { label: "forester build", kind: "tool", durationMs: 2090 }],
    },
    { name: "publish", status: "failed", startedAt: 1005, durationMs: 30, detail: "subprocess failed", parts: [] },
    { name: "graph-data", status: "skipped", startedAt: null, durationMs: 0, detail: "upstream-failed", parts: [] },
  ]);
  assert.equal(run.failed, 1);
  assert.notEqual(run.finishedAt, null);
});

test("an event for a stage not in the plan changes nothing", () => {
  const run = fold([{ type: "plan", stages: ["forester"] }, { type: "start", name: "publish" }]);
  assert.deepEqual(run.stages.map((r) => r.status), ["pending"]);
});

test("a process that dies mid-stage fails that stage and closes the run", () => {
  const run = endRun(fold([{ type: "plan", stages: ["forester", "publish"] }, { type: "start", name: "forester" }]), 5000, 1);
  assert.deepEqual(run.stages.map((r) => [r.status, r.detail]), [["failed", "the build exited with code 1"], ["pending", null]]);
  assert.equal(run.finishedAt, 5000);
  assert.equal(run.failed, 1);
  const finished = fold([{ type: "plan", stages: [] }, { type: "finish", durationMs: 1, failed: 0 }]);
  assert.equal(endRun(finished, 9999, 0), finished, "a run that finished is left as it was");
});

test("parts stay on their stage, in the order they ended, and a part for an unplanned stage is dropped", () => {
  const run = fold([
    { type: "plan", stages: ["forester", "xslt"] },
    { type: "start", name: "xslt" },
    { type: "part", name: "xslt", part: { label: "render pages", kind: "phase", durationMs: 7 } },
    { type: "part", name: "forester", part: { label: "forester build", kind: "tool", durationMs: 9 } },
    { type: "part", name: "nope", part: { label: "x", kind: "tool", durationMs: 1 } },
    { type: "part", name: "xslt", part: { label: "commit", kind: "phase", durationMs: 3 } },
  ]);
  assert.deepEqual(run.stages.map((r) => [r.name, r.parts.map((p) => p.label)]), [["forester", ["forester build"]], ["xslt", ["render pages", "commit"]]]);
});

test("a stage that ends keeps its parts, and a stream without part events (older builds) gives rows with none", () => {
  const withParts = fold([
    { type: "plan", stages: ["publish"] },
    { type: "part", name: "publish", part: { label: "commit", kind: "phase", durationMs: 3 } },
    { type: "end", name: "publish", outcome: "cached", durationMs: 12 },
  ]);
  assert.deepEqual(withParts.stages[0]?.parts, [{ label: "commit", kind: "phase", durationMs: 3 }]);
  const old = fold([{ type: "plan", stages: ["publish"] }, { type: "start", name: "publish" }, { type: "end", name: "publish", outcome: "ran", durationMs: 5 }]);
  assert.deepEqual(old.stages[0]?.parts, []);
});

test("a new plan starts every row with no parts", () => {
  const first = fold([{ type: "plan", stages: ["a"] }, { type: "part", name: "a", part: { label: "x", kind: "tool", durationMs: 1 } }]);
  const next = applyBuildEvent(first, { type: "plan", stages: ["a"] }, 2000);
  assert.deepEqual(next.stages[0]?.parts, []);
});
