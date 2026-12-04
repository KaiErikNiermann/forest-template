import { existsSync } from "node:fs";
import * as path from "node:path";
import chokidar from "chokidar";
import picomatch from "picomatch";
import { match } from "ts-pattern";
import { runRegistry } from "./executor";
import { rootLogger } from "./log";
import type { FileEvent, RunOptions, Stage, StageName } from "./types";

/** Never watched, whatever a stage's globs say. */
const IGNORED_DIRS = ["**/.git/**", "**/node_modules/**", "**/.lake/**", "**/_out/**"];

/** A file event is relevant to a stage if any of its input globs matches the path. */
const buildAffectedDispatcher = (
  root: string,
  stages: readonly Stage[],
): ((p: string) => Set<StageName>) => {
  const compiled: Array<{ name: StageName; matchers: ((s: string) => boolean)[] }> = stages.map((s) => ({
    name: s.name,
    matchers: s.inputs.map((g) => picomatch(g, { dot: true })),
  }));

  return (absPath: string) => {
    const rel = path.relative(root, absPath).split(path.sep).join("/");
    const hits = new Set<StageName>();
    for (const { name, matchers } of compiled) {
      if (matchers.some((m) => m(rel))) hits.add(name);
    }
    return hits;
  };
};

/** The static prefix of a glob — `trees/**\/*.tree` → `trees`, `forest.toml` → itself. */
const baseOf = (pattern: string): string => picomatch.scan(pattern).base;

/**
 * True when `pattern` addresses files this build writes — i.e. it lives at or
 * under some stage's declared output base.
 *
 * Generated inputs must not be watched. Watching them makes the build its own
 * trigger: `publish` writes `output/notes/**\/index.html`, which is also an
 * input of `publish`, `katex-check` and `math-layout`, so every rebuild
 * immediately schedules another one. Those edges are already carried by
 * `dependsOn` (every stage reading generated input declares its producer as a
 * dependency), so `withDownstream` propagates them without a filesystem event.
 */
const isGenerated = (pattern: string, outputBases: readonly string[]): boolean => {
  const b = baseOf(pattern);
  return outputBases.some((o) => o !== "" && (b === o || b.startsWith(`${o}/`)));
};

/** Drop any root nested under another — watching the ancestor already covers it. */
const collapseNested = (roots: readonly string[]): readonly string[] => {
  const sorted = [...new Set(roots)].sort();
  const kept: string[] = [];
  for (const r of sorted) {
    if (kept.some((k) => r === k || r.startsWith(`${k}/`))) continue;
    kept.push(r);
  }
  return kept;
};

/**
 * The real paths chokidar should watch.
 *
 * chokidar removed glob support in v4, so a pattern handed to `watch()` is
 * treated as a literal path: `trees/**\/*.tree` watched nothing, and every
 * `.tree` edit went unnoticed while literal-path inputs (`forest.toml`,
 * `theme/style.css`) still fired. We therefore watch each glob's static prefix
 * — a real directory chokidar recurses into — and keep the glob semantics in
 * `buildAffectedDispatcher`, which filters the resulting events.
 */
const watchRootsFor = (root: string, stages: readonly Stage[]): readonly string[] => {
  const outputBases = [...new Set(stages.flatMap((s) => s.outputs.map(baseOf)))];
  const roots = stages
    .flatMap((s) => s.inputs)
    .filter((p) => !isGenerated(p, outputBases))
    // An unscoped pattern (`**\/*.ts`) has no static prefix; fall back to the
    // project root and let IGNORED_DIRS keep the traversal sane.
    .map((p) => baseOf(p) || ".");
  return collapseNested(roots).filter((r) => existsSync(path.join(root, r)));
};

/**
 * Expand a set of directly-affected stages with everything downstream of them.
 *
 * The watcher passes its result as the executor's `--only` filter, which skips
 * anything outside the set — it does not pull in dependents. Since generated
 * inputs are deliberately unwatched, a `.tree` edit only hits `forester` (and
 * the other tree readers) directly; `xslt`, `publish` and the rest have to come
 * from the dependency graph. Stages whose inputs did not actually change still
 * cache-hit in milliseconds, so over-including is cheap and under-including
 * silently serves stale pages.
 */
const withDownstream = (stages: readonly Stage[], direct: ReadonlySet<StageName>): Set<StageName> => {
  const dependents = new Map<StageName, StageName[]>();
  for (const s of stages) {
    for (const dep of s.dependsOn) {
      dependents.set(dep, [...(dependents.get(dep) ?? []), s.name]);
    }
  }
  const out = new Set<StageName>(direct);
  const queue = [...direct];
  while (queue.length > 0) {
    const name = queue.shift();
    if (name === undefined) continue;
    for (const next of dependents.get(name) ?? []) {
      if (out.has(next)) continue;
      out.add(next);
      queue.push(next);
    }
  }
  return out;
};

const summarizeEvent = (e: FileEvent): string =>
  match(e)
    .with({ kind: "add" }, (x) => `+ ${x.path}`)
    .with({ kind: "change" }, (x) => `~ ${x.path}`)
    .with({ kind: "unlink" }, (x) => `- ${x.path}`)
    .exhaustive();

/**
 * Start chokidar against the real directories behind every stage's input globs.
 * On any change, accumulate affected stage names (plus their downstream) across
 * a debounce window and rerun the registry filtered by --only those stages.
 */
export const watch = async (
  root: string,
  stages: readonly Stage[],
  opts: RunOptions = {},
): Promise<void> => {
  const log = rootLogger.child("watch");
  const dispatch = buildAffectedDispatcher(root, stages);
  const manualOnly = new Set<StageName>(stages.filter((s) => s.manualOnly).map((s) => s.name));
  const roots = watchRootsFor(root, stages);

  // Belt-and-braces against the self-trigger: even inside a watched source
  // directory (`theme/`, say, which also receives the generated `style.css`),
  // an event on something the build produces must not schedule a rebuild.
  const isOutput = (() => {
    const matchers = stages.flatMap((s) => s.outputs.map((g) => picomatch(g, { dot: true })));
    return (rel: string): boolean => matchers.some((m) => m(rel));
  })();

  const watcher = chokidar.watch([...roots], {
    cwd: root,
    ignored: IGNORED_DIRS,
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 },
  });

  let pending = new Set<StageName>();
  let debounceTimer: NodeJS.Timeout | null = null;
  let running = false;
  let queued = false;

  const flush = async (): Promise<void> => {
    if (running) {
      queued = true;
      return;
    }
    const affected = pending;
    pending = new Set();
    opts.onWatchTick?.(affected.size);
    if (affected.size === 0) return;
    const scheduled = [...withDownstream(stages, affected)].filter((n) => !manualOnly.has(n));
    if (scheduled.length === 0) return;
    log.info(`rerunning: ${scheduled.join(", ")}`);
    running = true;
    try {
      const result = await runRegistry(root, stages, {
        ...opts,
        only: scheduled,
      });
      if (result.interrupted) process.exit(130);
    } finally {
      running = false;
      if (queued) {
        queued = false;
        if (debounceTimer === null) void flush();
      }
    }
  };

  const onEvent = (kind: FileEvent["kind"]) => (relPath: string): void => {
    const rel = relPath.split(path.sep).join("/");
    if (isOutput(rel)) return;
    const hits = dispatch(path.join(root, rel));
    if (hits.size === 0) return;
    log.info(summarizeEvent({ kind, path: rel }));
    for (const name of hits) pending.add(name);
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flush();
    }, 250);
  };

  watcher
    .on("add", onEvent("add"))
    .on("change", onEvent("change"))
    .on("unlink", onEvent("unlink"));

  log.info(`watching ${roots.length} paths: ${roots.join(", ")}`);
  if (manualOnly.size > 0) {
    log.info(`manual-only (run with --only): ${[...manualOnly].join(", ")}`);
  }

  await new Promise<void>(() => {
    // run forever; SIGINT shutdown handled by Node default
  });
};
