/**
 * Forester's phase lines (src/build/forester-phases.ts) and the stderr
 * line hook that reads them (src/build/exec.ts runSubprocess).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { runSubprocess } from "../exec";
import { foresterPart } from "../forester-phases";

test("a phase line is a phase part inside the call; a tool line a tool part with its count", () => {
  assert.deepEqual(foresterPart(String.raw`{"forester_phase":"parse","ms":5.14}`, "forester build"),
    { label: "parse", kind: "phase", durationMs: 5, within: "forester build" });
  assert.deepEqual(foresterPart(String.raw`{"forester_tool":"latex","ms":5391.8,"count":30}`, "forester build"),
    { label: "latex ×30", kind: "tool", durationMs: 5392, within: "forester build" });
});

test("any other line is not a part: forester's own messages, broken JSON, a bad time", () => {
  for (const line of ["", "Success!", " ■ trees/x.tree:3: error", String.raw`{"forester_phase":"parse"`, String.raw`{"forester_phase":"parse","ms":-1}`,
    String.raw`{"forester_phase":7,"ms":1}`, String.raw`{"forester_tool":"latex","ms":1}`, String.raw`{"other":1}`]) {
    assert.equal(foresterPart(line, "forester build"), null, line);
  }
});

test("the line hook sees whole lines, also split across writes, and a line it takes is not kept", async () => {
  const seen: string[] = [];
  // Two writes that split a line, then a last line with no newline.
  const script = String.raw`process.stderr.write("keep one\ntak"); setTimeout(() => { process.stderr.write("en\nkeep two\nlast"); process.exit(3); }, 50);`;
  const error = await runSubprocess(process.execPath, ["-e", script], { onStderrLine: (line) => { seen.push(line); return line === "taken"; } })
    .then(() => null, (error_: unknown) => error_);
  assert.deepEqual(seen, ["keep one", "taken", "keep two", "last"]);
  const stderr = (error as { stageError?: { stderr?: string } } | null)?.stageError?.stderr;
  assert.equal(stderr, "keep one\nkeep two\nlast\n");
});
