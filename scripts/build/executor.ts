import * as path from "node:path";
import picomatch from "picomatch";
import { StageExecError, formatStageError, runSubprocess } from "./exec";
import { makeFsBundle } from "./fs";
import { hashFiles, hashShort } from "./hash";
import { rootLogger } from "./log";
import { makeReporter } from "./reporter";
import type {
  RunOptions,
  RunResult,
  Stage,
  StageContext,
  StageError,
  StageName,
  StageOutcome,
} from "./types";

const CACHE_DIR = "build/.cache";

const validateRegistry = (stages: readonly Stage[]): readonly Stage[] => {
  const names = new Set<StageName>(stages.map((s) => s.name));
  for (const s of stages) {
    for (const dep of s.dependsOn) {
      if (!names.has(dep)) {
        throw new Error(`stage "${s.name}" depends on unknown stage "${dep}"`);
      }
    }
  }
  return stages;
};

const topoSort = (stages: readonly Stage[]): readonly Stage[] => {
  const byName = new Map(stages.map((s) => [s.name, s]));
  const sorted: Stage[] = [];
  const seen = new Set<StageName>();
  const visiting = new Set<StageName>();

  const visit = (name: StageName): void => {
    if (seen.has(name)) return;
    if (visiting.has(name)) {
      throw new Error(`dependency cycle through "${name}"`);
    }
    visiting.add(name);
    const s = byName.get(name);
    if (!s) throw new Error(`unknown stage "${name}"`);
    for (const dep of s.dependsOn) visit(dep);
    visiting.delete(name);
    seen.add(name);
    sorted.push(s);
  };

  for (const s of stages) visit(s.name);
  return sorted;
};

const cachePath = (root: string, name: StageName): string =>
  path.join(root, CACHE_DIR, `${name}.hash`);

const readCachedHash = async (root: string, name: StageName): Promise<string | null> => {
  try {
    const fs = makeFsBundle(root);
    if (!(await fs.exists(cachePath(root, name)))) return null;
    return (await fs.read(cachePath(root, name))).toString("utf-8").trim();
  } catch {
    return null;
  }
};

const writeCachedHash = async (root: string, name: StageName, hex: string): Promise<void> => {
  const fs = makeFsBundle(root);
  await fs.write(cachePath(root, name), hex);
};

const computeStageHash = async (root: string, stage: Stage): Promise<string> => {
  const fs = makeFsBundle(root);
  const paths = await fs.glob(stage.inputs);
  return hashFiles(root, paths);
};

/**
 * Conservative check for whether running a stage could mutate files that also
 * feed its input hash — i.e. an input glob and an output glob share a base
 * directory (one is an ancestor of, or equal to, the other). Used to decide
 * whether the post-run re-hash is necessary. Errs towards `true` (re-hash) when
 * a base is empty/unknown, so this can only ever cost a redundant re-hash, never
 * skip a needed one.
 */
const inputsMayOverlapOutputs = (stage: Stage): boolean => {
  const base = (p: string): string => picomatch.scan(p).base;
  const related = (a: string, b: string): boolean =>
    a === "" || b === "" || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  const inBases = stage.inputs.map(base);
  const outBases = stage.outputs.map(base);
  return inBases.some((i) => outBases.some((o) => related(i, o)));
};

const outputsExist = async (root: string, stage: Stage): Promise<boolean> => {
  const fs = makeFsBundle(root);
  for (const pat of stage.outputs) {
    // For exact paths (no glob chars) check existence directly.
    if (!/[*?[\]{}]/.test(pat)) {
      if (!(await fs.exists(path.join(root, pat)))) return false;
      continue;
    }
    const matches = await fs.glob([pat]);
    if (matches.length === 0) return false;
  }
  return true;
};

/** A signal for read-only paths (dry-run) that never abort. */
const NEVER_ABORTS = new AbortController().signal;

const buildContext = (
  root: string,
  stage: Stage,
  verbose: boolean,
  signal: AbortSignal,
): StageContext => {
  const stageLogger = rootLogger.child(stage.name);
  return {
    root,
    stageName: stage.name,
    logger: stageLogger,
    exec: (cmd, args, opts) =>
      runSubprocess(cmd, args, {
        cwd: opts?.cwd ?? root,
        ...(opts?.env === undefined ? {} : { env: opts.env }),
        verbose: opts?.verbose ?? verbose,
      }),
    fs: makeFsBundle(root),
    signal,
  };
};

const runStage = async (
  root: string,
  stage: Stage,
  verbose: boolean,
  signal: AbortSignal,
): Promise<StageOutcome> => {
  const ctx = buildContext(root, stage, verbose, signal);
  const t0 = Date.now();
  try {
    const beforeHex = stage.cacheKey ? await stage.cacheKey(ctx) : await computeStageHash(root, stage);
    const cached = await readCachedHash(root, stage.name);
    if (cached === beforeHex && (await outputsExist(root, stage))) {
      return { kind: "cached", name: stage.name, hashShort: hashShort(beforeHex) };
    }
    await stage.run(ctx);
    // Re-hash after running ONLY when the stage may have mutated its own inputs
    // (its input and output globs share a base, e.g. publish writes the
    // output/notes/**/index.html it also reads). For such stages the post-run
    // hash is a steady-state "after" snapshot next builds compare against.
    // When inputs and outputs are disjoint, running cannot change the inputs, so
    // afterHex === beforeHex — recomputing it would re-read every input file's
    // bytes for nothing. (A custom cacheKey may hash anything, so always re-run
    // it.) Worst case of a misjudged disjoint stage is a spurious rebuild next
    // run, never stale output: the stored hash is only ever compared against a
    // freshly recomputed current hash.
    const afterHex =
      stage.cacheKey
        ? await stage.cacheKey(ctx)
        : (inputsMayOverlapOutputs(stage)
            ? await computeStageHash(root, stage)
            : beforeHex);
    await writeCachedHash(root, stage.name, afterHex);
    return {
      kind: "ran",
      name: stage.name,
      durationMs: Date.now() - t0,
      hashShort: hashShort(afterHex),
    };
  } catch (error_) {
    const error: StageError =
      error_ instanceof StageExecError
        ? error_.stageError
        : {
            kind: "stage-threw",
            message: error_ instanceof Error ? error_.message : String(error_),
            ...(error_ instanceof Error && error_.stack !== undefined ? { stack: error_.stack } : {}),
          };
    return { kind: "failed", name: stage.name, error };
  }
};

/** The one-line reason a stage failed, for the reporter to colour and place. */
const describeFailure = (o: StageOutcome): string =>
  o.kind === "failed" ? formatStageError(o.error) : "";

/**
 * Print the topological plan + which stages would currently cache-hit.
 * Read-only — does not run any stage.
 */
export const printDryRun = async (root: string, registry: readonly Stage[]): Promise<void> => {
  const stages = topoSort(validateRegistry(registry));
  process.stdout.write("plan:\n");
  for (const s of stages) {
    const hex = s.cacheKey
      ? await s.cacheKey(buildContext(root, s, false, NEVER_ABORTS))
      : await computeStageHash(root, s);
    const cached = await readCachedHash(root, s.name);
    const hits = cached === hex && (await outputsExist(root, s));
    const depBit = s.dependsOn.length > 0 ? `← ${s.dependsOn.join(",")}` : "(root)";
    process.stdout.write(`  ${hits ? "✓" : "·"} ${s.name.padEnd(14)} ${depBit}\n`);
  }
};

/**
 * Print Graphviz dot for the dep graph.
 */
export const printGraph = (registry: readonly Stage[]): void => {
  const stages = validateRegistry(registry);
  process.stdout.write("digraph build {\n  rankdir=LR;\n  node [shape=box, style=rounded];\n");
  for (const s of stages) {
    for (const dep of s.dependsOn) {
      process.stdout.write(`  "${dep}" -> "${s.name}";\n`);
    }
    if (s.dependsOn.length === 0) {
      process.stdout.write(`  "${s.name}";\n`);
    }
  }
  process.stdout.write("}\n");
};

/**
 * Run the full registry once. Stages with all upstreams `cached` or `ran` go
 * in the next wave. A `failed` outcome marks the rest of its downstream
 * subgraph as `skipped (upstream-failed)`. Outcomes are emitted via
 * `onProgress` as they finalize.
 */
export const runRegistry = async (
  root: string,
  registry: readonly Stage[],
  opts: RunOptions = {},
): Promise<RunResult> => {
  const stages = topoSort(validateRegistry(registry));
  const byName = new Map(stages.map((s) => [s.name, s]));
  const only = opts.only ? new Set<StageName>(opts.only) : null;
  const verbose = opts.verbose ?? false;
  const emit = opts.onProgress ?? (() => {});
  const log = rootLogger;

  // One abort scope per run, tripped by Ctrl-C. Stages that own long-lived
  // resources (math-layout's headless Chrome) poll `ctx.signal` and unwind
  // through their own cleanup instead of being orphaned when Node exits.
  const aborter = new AbortController();
  const onInterrupt = (): void => {
    // Installing a handler suppresses Node's default "die on SIGINT", so the
    // second Ctrl-C has to do it — otherwise a stage that ignores its signal
    // would make the build uninterruptible.
    if (aborter.signal.aborted) {
      log.error("interrupted again — exiting now");
      process.exit(130);
    }
    log.warn("interrupted — unwinding running stages (Ctrl-C again to force quit)");
    aborter.abort(new Error("build interrupted"));
  };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onInterrupt);

  // The reporter counts progress over the stages this run was asked for, so a
  // scoped rebuild reads [1/2] rather than [17/18].
  const reporter = makeReporter(
    stages.filter((s) => !only || only.has(s.name)).map((s) => s.name),
    describeFailure,
  );
  const startedAt = Date.now();

  /** Final outcome for each stage, in declaration order. */
  const final = new Map<StageName, StageOutcome>();
  /** Names that already failed (their downstreams will be marked skipped). */
  const failedUpstreamFor = new Map<StageName, StageName>(); // dep → root cause

  const propagateFailure = (causeRoot: StageName): void => {
    // Walk downstream from causeRoot, mark anything not yet completed as upstream-failed.
    const downstream: StageName[] = [];
    for (const s of stages) {
      if (s.dependsOn.some((d) => d === causeRoot || downstream.includes(d))) {
        downstream.push(s.name);
      }
    }
    for (const n of downstream) {
      if (!failedUpstreamFor.has(n)) failedUpstreamFor.set(n, causeRoot);
    }
  };

  // Run in waves: each wave contains stages whose deps are all finalized
  // (either cached/ran or failed/skipped).
  const remaining = new Set<StageName>(stages.map((s) => s.name));
  while (remaining.size > 0) {
    const wave: Stage[] = [];
    for (const name of remaining) {
      const s = byName.get(name);
      if (!s) continue;
      if (s.dependsOn.every((d) => final.has(d))) wave.push(s);
    }
    if (wave.length === 0) {
      log.error("executor stalled — possible cycle escaped validation");
      break;
    }
    // Named before the wave runs, so a long stage is visibly in flight rather
    // than silence until it finishes.
    reporter.waveStart(
      wave
        .filter((s) => !(only && !only.has(s.name)))
        .filter((s) => !(s.manualOnly && (opts.skipManual ?? false) && !only?.has(s.name)))
        .filter((s) => !failedUpstreamFor.has(s.name))
        .map((s) => s.name),
    );
    const results = await Promise.all(
      wave.map(async (s): Promise<StageOutcome> => {
        if (only && !only.has(s.name)) {
          return { kind: "skipped", name: s.name, reason: { kind: "not-in-only-filter" } };
        }
        // `only` naming a manual-only stage is an explicit request for it, so
        // `--only math-layout --skip-manual` still runs it.
        if (s.manualOnly && (opts.skipManual ?? false) && !only?.has(s.name)) {
          return { kind: "skipped", name: s.name, reason: { kind: "manual-only" } };
        }
        if (failedUpstreamFor.has(s.name)) {
          const upstream = failedUpstreamFor.get(s.name);
          if (upstream) {
            return {
              kind: "skipped",
              name: s.name,
              reason: { kind: "upstream-failed", upstream },
            };
          }
        }
        return runStage(root, s, verbose, aborter.signal);
      }),
    );
    for (const r of results) {
      final.set(r.name, r);
      remaining.delete(r.name);
      reporter.stageDone(r);
      emit(r);
      if (r.kind === "failed") propagateFailure(r.name);
    }
  }

  const outcomes = stages.map((s): StageOutcome => {
    const o = final.get(s.name);
    if (o) return o;
    // Defensive — shouldn't happen, but typecheck demands.
    return { kind: "skipped", name: s.name, reason: { kind: "no-inputs" } };
  });
  const failed = outcomes.filter((o) => o.kind === "failed").length;
  process.off("SIGINT", onInterrupt);
  process.off("SIGTERM", onInterrupt);

  reporter.finish(outcomes, Date.now() - startedAt);

  return { outcomes, failed, interrupted: aborter.signal.aborted };
};
