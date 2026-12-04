/**
 * compile.ts — compile a templated copy with `latex`, the way the forest's own
 * figures are compiled (forest.toml `[forest.latex] compile_command`, rerun
 * while the log asks for another pass), and say why it failed when it did.
 * Used by the batch check (src/latex-copy-check.ts); output goes to a
 * scratch directory the caller names and is removed when the job ends.
 */

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The most passes a document gets: forester's `max_latex_passes` default. */
export const MAX_PASSES = 3;
const PASS_TIMEOUT_MS = 90_000;

export type CompileOutcome =
  | { readonly ok: true; readonly passes: number }
  | { readonly ok: false; readonly passes: number; readonly reason: string; readonly detail: string };

const WANTS_RERUN = /Rerun to get|Label\(s\) may have changed/;

/** The class of a failed run, from its log: the first `!` line, with the control sequence or file it is about. */
export const failureReason = (log: string): { readonly reason: string; readonly detail: string } => {
  const lines = log.split("\n");
  const at = lines.findIndex((line) => line.startsWith("!"));
  if (at === -1) return { reason: "no error in the log", detail: lines.slice(-12).join("\n") };
  const message = lines[at]!.replace(/^!\s*/, "").replace(/^(LaTeX|Package \S+) Error:\s*/, "$1: ").trim();
  const detail = lines.slice(at, at + 6).join("\n");
  const missing = /File [`']([^']+)' not found/.exec(message);
  if (missing !== null) return { reason: `missing file ${missing[1]}`, detail };
  if (message.startsWith('Undefined control sequence')) {
    // TeX ends the first context line at the culprit ("the control sequence at the end of the top line").
    const sequences = [...(lines[at + 1] ?? "").matchAll(/\\[A-Za-z@]+/g)].map((m) => m[0]);
    return { reason: `Undefined control sequence ${sequences.at(-1) ?? ""}`.trim(), detail };
  }
  return { reason: message.replace(/\.$/, ""), detail };
};

/** Compile `document` as `job.tex` in a fresh directory under `scratch`. A failure is an outcome, not a throw. */
export const compileDocument = async (document: string, command: readonly string[], scratch: string): Promise<CompileOutcome> => {
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(path.join(scratch, "job-"));
  const [latex = "latex", ...args] = command;
  try {
    writeFileSync(path.join(dir, "job.tex"), document);
    for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
      try {
        await run(latex, [...args, "job.tex"], { cwd: dir, maxBuffer: 64 << 20, timeout: PASS_TIMEOUT_MS });
      } catch (error) {
        const logFile = path.join(dir, "job.log");
        const log = existsSync(logFile) ? readFileSync(logFile, "utf8") : String(error);
        return { ok: false, passes: pass, ...failureReason(log) };
      }
      if (!WANTS_RERUN.test(readFileSync(path.join(dir, "job.log"), "utf8"))) return { ok: true, passes: pass };
    }
    return { ok: true, passes: MAX_PASSES };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
