/**
 * How a build run is presented on a terminal.
 *
 * All build output goes to **stderr**, so stdout stays clean for anything that
 * pipes a stage's own output. `picocolors` turns itself off when the stream is
 * not a TTY and honours NO_COLOR/FORCE_COLOR, so CI logs and the dev server's
 * captured output stay plain text without a second code path here.
 *
 * Deliberately line-oriented rather than a cursor-redrawn live view: stages run
 * in concurrent waves, the same output is read back from CI logs and from the
 * dev server's console, and an in-place renderer degrades badly in both. The
 * progress counter and the closing timing chart give the same information
 * without owning the cursor.
 */

import pc from "picocolors";
import { match } from "ts-pattern";
import type { SkipReason, StageName, StageOutcome } from "./types";

const skipReason = (reason: SkipReason): string =>
  match(reason)
    .with({ kind: "no-inputs" }, () => "no inputs")
    .with({ kind: "upstream-failed" }, (r) => `upstream ${r.upstream} failed`)
    .with({ kind: "not-in-only-filter" }, () => "not in --only")
    .with({ kind: "manual-only" }, () => "manual-only")
    .exhaustive();

const out = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

/** Widest stage name, so the columns line up whatever the registry holds. */
const nameWidth = (names: readonly StageName[]): number =>
  names.reduce((w, n) => Math.max(w, n.length), 0);

/** `2750` → `2.75s`, `98` → `98ms`. Durations are read, not computed with. */
const duration = (ms: number): string => (ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`);

/**
 * A progress counter over stages *finalized*, not started: a wave of eight that
 * all cache-hit should read as eight steps of progress, not one.
 */
const counter = (done: number, total: number): string =>
  pc.dim(`[${String(done).padStart(String(total).length)}/${total}]`);

export interface Reporter {
  /** A wave of stages is about to run concurrently. */
  waveStart: (names: readonly StageName[]) => void;
  /** One stage reached a final state. */
  stageDone: (outcome: StageOutcome) => void;
  /** Everything is finalized; print the summary and the timing chart. */
  finish: (outcomes: readonly StageOutcome[], wallMs: number) => void;
}

const MARK = {
  ran: pc.green("✓"),
  cached: pc.dim("·"),
  skipped: pc.dim("–"),
  failed: pc.red("✗"),
} as const;

/** One line per finalized stage: mark, name, and what happened to it. */
const outcomeLine = (o: StageOutcome, width: number, formatError: (o: StageOutcome) => string): string => {
  const name = o.name.padEnd(width);
  return match(o)
    .with({ kind: "ran" }, (x) => `${MARK.ran} ${name}  ${pc.cyan(duration(x.durationMs))} ${pc.dim(`(${x.hashShort})`)}`)
    .with({ kind: "cached" }, (x) => `${MARK.cached} ${pc.dim(name)}  ${pc.dim("cached")} ${pc.dim(`(${x.hashShort})`)}`)
    .with(
      { kind: "skipped" },
      (x) => `${MARK.skipped} ${pc.dim(name)}  ${pc.dim(`skipped — ${skipReason(x.reason)}`)}`,
    )
    // First line only: the running log is a column, and the full text (stack,
    // subprocess stderr) is reprinted in the failure block after the summary.
    .with(
      { kind: "failed" },
      (x) => `${MARK.failed} ${pc.red(name)}  ${pc.red(formatError(x).split("\n")[0] ?? "failed")}`,
    )
    .exhaustive();
};

/** How many stages a timing chart is worth showing before it is just noise. */
const CHART_ROWS = 8;
const CHART_WIDTH = 28;
/** Below this a stage is not what anyone is waiting on; charting it adds noise. */
const CHART_FLOOR_MS = 50;

/**
 * Horizontal bars for the stages that actually cost something, longest first.
 * Scaled to the slowest stage rather than to wall time — the question this
 * answers is "what should I go and make faster", and waves overlap.
 */
const timingChart = (outcomes: readonly StageOutcome[], width: number): readonly string[] => {
  const ran = outcomes
    .filter((o): o is Extract<StageOutcome, { kind: "ran" }> => o.kind === "ran")
    .filter((o) => o.durationMs >= CHART_FLOOR_MS)
    .sort((a, b) => b.durationMs - a.durationMs);
  if (ran.length === 0) return [];

  const slowest = ran[0]?.durationMs ?? 1;
  const shown = ran.slice(0, CHART_ROWS);
  const lines = shown.map((o) => {
    const filled = Math.max(1, Math.round((o.durationMs / slowest) * CHART_WIDTH));
    const bar = o.durationMs === slowest ? pc.yellow("█".repeat(filled)) : pc.blue("█".repeat(filled));
    return `  ${o.name.padEnd(width)}  ${duration(o.durationMs).padStart(7)}  ${bar}`;
  });
  if (ran.length > shown.length) {
    lines.push(pc.dim(`  ${`+${ran.length - shown.length} more`.padEnd(width)}`));
  }
  return lines;
};

/**
 * A stage the `--only` filter excluded is not news — it was never asked for.
 * Those outcomes are dropped from both the running log and the tally, so a
 * scoped rebuild reads as "2 stages" rather than "2 stages and 16 refusals".
 */
const outOfScope = (o: StageOutcome): boolean =>
  o.kind === "skipped" && o.reason.kind === "not-in-only-filter";

/** `scope` is the stages this run was actually asked for — see `outOfScope`. */
export const makeReporter = (scope: readonly StageName[], formatError: (o: StageOutcome) => string): Reporter => {
  const width = nameWidth(scope);
  const total = scope.length;
  let done = 0;

  return {
    waveStart: (names) => {
      if (names.length === 0) return;
      out(`${pc.dim("▸")} ${pc.dim(names.join(" "))}`);
    },
    stageDone: (outcome) => {
      if (outOfScope(outcome)) return;
      done += 1;
      out(`${counter(done, total)} ${outcomeLine(outcome, width, formatError)}`);
    },
    finish: (all, wallMs) => {
      const outcomes = all.filter((o) => !outOfScope(o));
      const tally = { ran: 0, cached: 0, skipped: 0, failed: 0 };
      for (const o of outcomes) tally[o.kind] += 1;

      const parts = [
        tally.ran > 0 ? pc.green(`${tally.ran} ran`) : null,
        tally.cached > 0 ? pc.dim(`${tally.cached} cached`) : null,
        tally.skipped > 0 ? pc.dim(`${tally.skipped} skipped`) : null,
        tally.failed > 0 ? pc.red(`${tally.failed} failed`) : null,
      ].filter((p): p is string => p !== null);

      out("");
      out(`  ${parts.join(pc.dim(" · "))}  ${pc.dim("in")} ${pc.bold(duration(wallMs))}`);

      const chart = timingChart(outcomes, width);
      if (chart.length > 0) {
        out("");
        for (const line of chart) out(line);
      }

      if (tally.failed > 0) {
        out("");
        for (const o of outcomes) {
          if (o.kind !== "failed") continue;
          const [first, ...rest] = formatError(o).split("\n");
          out(`${pc.red("✗")} ${pc.bold(o.name)}  ${first ?? "failed"}`);
          for (const line of rest) out(`    ${pc.dim(line)}`);
        }
      }
      out("");
    },
  };
};
