/**
 * build-run.ts — a build's progress as one value, folded from its BuildEvents.
 *
 * The dev server keeps the current run and sends it whole to the page after
 * every event; the page's build badge (src/dev/build-status.ts) only draws
 * it. Nothing here or there names a stage: the rows are whatever the `plan`
 * event listed, which comes from the stage registry, so a new stage shows up in
 * the badge with no change on either side.
 */

/** How a stage ended: StageOutcome's kinds (types.ts), restated so this file needs no Node types. */
export type StageEnd = "cached" | "ran" | "skipped" | "failed";

/**
 * What a run reports as it goes. `plan` comes first and names the stages this
 * run will report on, in order; each then gets a `start` (if it runs at all) and
 * an `end`; `finish` closes the run. Plain data, written as JSON lines by
 * `src/build.ts --events-fd`.
 */
export type BuildEvent =
  | { readonly type: "plan"; readonly stages: readonly string[] }
  | { readonly type: "start"; readonly name: string }
  | {
    readonly type: "end";
    readonly name: string;
    readonly outcome: StageEnd;
    /** Wall time from the stage's start to its end; 0 for a stage that never started. */
    readonly durationMs: number;
    /** Why it failed or was skipped, in one line. */
    readonly detail?: string;
  }
  /** A part of a running stage, once it ends: an external tool it ran, its cache check, or a phase it timed itself. */
  | { readonly type: "part"; readonly name: string; readonly part: StagePart }
  | { readonly type: "finish"; readonly durationMs: number; readonly failed: number };

/** What a stage's time went on: `tool` an external process (its command), `phase` a step of the stage's own. */
export interface StagePart {
  readonly label: string;
  readonly kind: "tool" | "phase";
  readonly durationMs: number;
  /** The label of the part this one is inside (forester's own phases, inside its `forester build` call). */
  readonly within?: string;
}

export type StageStatus = "pending" | "running" | StageEnd;

export interface StageRow {
  readonly name: string;
  readonly status: StageStatus;
  /** When it started (the server's clock), or null before. */
  readonly startedAt: number | null;
  /** Set once the stage has ended. */
  readonly durationMs: number | null;
  /** Why it failed or was skipped. */
  readonly detail: string | null;
  /** Its parts so far, in the order they ended. */
  readonly parts: readonly StagePart[];
}

export interface BuildRun {
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly failed: number;
  readonly stages: readonly StageRow[];
}

/**
 * Stages that change what a page loads (the theme's script and stylesheet,
 * highlight languages, the figures bundle): after one of these a page needs a
 * real load. Every other stage only changes content, which the dev page swaps
 * in (src/dev/live-update.ts); the dev server decides when to tell it.
 */
export const PAGE_ASSET_STAGES: ReadonlySet<string> = new Set(["bundle-js", "bundle-css", "theme-sync", "extra-languages", "d3-figures"]);

/** The stage whose end puts every page's HTML in place: the page can swap in as soon as it ends. */
export const PAGES_READY_STAGE = "publish";

/** The stages of `run` that have run so far. */
export const ranStages = (run: BuildRun): string[] => run.stages.filter((s) => s.status === "ran").map((s) => s.name);

export const startRun = (now: number): BuildRun => ({ startedAt: now, finishedAt: null, failed: 0, stages: [] });

const updateRow = (run: BuildRun, name: string, change: Partial<StageRow>): BuildRun => ({
  ...run,
  stages: run.stages.map((row) => (row.name === name ? { ...row, ...change } : row)),
});

export const applyBuildEvent = (run: BuildRun, event: BuildEvent, now: number): BuildRun => {
  switch (event.type) {
    case "plan": {
      return { ...run, stages: event.stages.map((name) => ({ name, status: "pending", startedAt: null, durationMs: null, detail: null, parts: [] })) };
    }
    case "start": {
      return updateRow(run, event.name, { status: "running", startedAt: now });
    }
    case "end": {
      return updateRow(run, event.name, { status: event.outcome, durationMs: event.durationMs, detail: event.detail ?? null });
    }
    case "part": {
      const row = run.stages.find((r) => r.name === event.name);
      return row === undefined ? run : updateRow(run, event.name, { parts: [...row.parts, event.part] });
    }
    case "finish": {
      return { ...run, finishedAt: now, failed: event.failed };
    }
  }
};

/**
 * Close a run whose process exited, whether or not it said `finish`: a stage
 * still running when the process died failed with it.
 */
export const endRun = (run: BuildRun, now: number, exitCode: number | null): BuildRun => {
  if (run.finishedAt !== null) return run;
  const why = `the build exited${exitCode === null ? "" : ` with code ${exitCode}`}`;
  const stages = run.stages.map((row) => (row.status === "running" ? { ...row, status: "failed" as const, detail: why } : row));
  return { ...run, stages, finishedAt: now, failed: stages.filter((row) => row.status === "failed").length };
};
