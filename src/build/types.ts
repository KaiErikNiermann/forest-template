import type { BuildEvent, StagePart } from "./build-run";

export type { BuildEvent } from "./build-run";

/**
 * Core types for the static-site build orchestrator.
 *
 * A `Stage` is one transformation: a set of input globs → declared output
 * paths/globs → a `run` function that performs the work. Stages are values,
 * not classes — the registry is just an `as const` array. The executor knows
 * nothing about individual stages; it topo-sorts, hashes inputs, and dispatches.
 *
 * StageName is exported as a string union so that `dependsOn` typos become
 * compile errors at the registry boundary.
 */

export type StageName =
  | "verso"
  | "forester"
  | "figure-margin"
  | "xslt"
  | "inline-verso"
  | "inline-assets"
  | "twoslash"
  | "bundle-js"
  | "bundle-css"
  | "theme-sync"
  | "publish"
  | "graph-vendor"
  | "graph-data"
  | "graph-page"
  | "flow-page"
  | "d3-figures"
  | "extra-languages"
  | "notation-registry"
  | "source-map"
  | "katex-check"
  | "macro-check"
  | "math-layout";

export const ALL_STAGE_NAMES: readonly StageName[] = [
  "verso",
  "forester",
  "figure-margin",
  "xslt",
  "inline-verso",
  "inline-assets",
  "twoslash",
  "bundle-js",
  "bundle-css",
  "theme-sync",
  "publish",
  "graph-vendor",
  "graph-data",
  "graph-page",
  "flow-page",
  "d3-figures",
  "extra-languages",
  "notation-registry",
  "source-map",
  "katex-check",
  "macro-check",
  "math-layout",
] as const;

export type Stage<N extends StageName = StageName> = Readonly<{
  name: N;
  dependsOn: readonly StageName[];
  inputs: readonly string[]; // globs (relative to project root)
  outputs: readonly string[]; // globs/paths (for visibility + skip rule)
  run: (ctx: StageContext) => Promise<void>;
  /** Optional override: return a cache key instead of hashing inputs. */
  cacheKey?: (ctx: StageContext) => Promise<string>;
  /**
   * Never scheduled by the watcher — run it explicitly with `--only <name>`.
   * For advisory checks too slow to sit in an edit→rebuild loop, where the
   * cost is paid per rebuild but the answer is only wanted before a push.
   */
  manualOnly?: boolean;
  /**
   * Not needed to show a page (the graph and flow pages, the source map, the
   * notation registry, checks): started only once every other stage is final,
   * so after an edit the pages are published first and these do not share the
   * build's thread with the page stages. The dev server swaps the page in when
   * publish ends (server.ts), so they no longer delay it.
   */
  background?: boolean;
}>;

export type ExecOpts = Readonly<{
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  verbose?: boolean;
  /** Each line the tool writes to stderr; true takes it, so it is not echoed. */
  onStderrLine?: (line: string) => boolean;
}>;

export type Logger = Readonly<{
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
  /** Prefixed sub-logger for a stage. */
  child: (prefix: string) => Logger;
}>;

export type StageContext = Readonly<{
  root: string;
  stageName: StageName;
  logger: Logger;
  /** Run an external tool; its wall time is reported as a part of the stage (the build status panel shows it). */
  exec: (cmd: string, args: readonly string[], opts?: ExecOpts) => Promise<void>;
  /** Time a step of the stage's own work, reported as a part of the stage. */
  time: <T>(label: string, step: () => Promise<T>) => Promise<T>;
  /** Report a part timed elsewhere (by the tool itself), as a part of the stage. */
  part: (part: StagePart) => void;
  fs: Readonly<{
    glob: (patterns: readonly string[]) => Promise<readonly string[]>;
    copy: (src: string, dst: string) => Promise<void>;
    read: (path: string) => Promise<Buffer>;
    write: (path: string, data: Buffer | string) => Promise<void>;
    mkdir: (path: string) => Promise<void>;
    rmrf: (path: string) => Promise<void>;
    exists: (path: string) => Promise<boolean>;
  }>;
  signal: AbortSignal;
}>;

export type StageError =
  | { kind: "missing-tool"; tool: string; hint?: string }
  | { kind: "subprocess-failed"; cmd: string; exitCode: number; stderr: string }
  | { kind: "input-not-found"; path: string }
  | { kind: "output-not-produced"; expected: string }
  | { kind: "stage-threw"; message: string; stack?: string };

export type StageOutcome =
  | { kind: "cached"; name: StageName; hashShort: string }
  | { kind: "ran"; name: StageName; durationMs: number; hashShort: string }
  | { kind: "skipped"; name: StageName; reason: SkipReason }
  | { kind: "failed"; name: StageName; error: StageError };

export type SkipReason =
  | { kind: "no-inputs" }
  | { kind: "upstream-failed"; upstream: StageName }
  | { kind: "not-in-only-filter" }
  | { kind: "manual-only" };

export type FileEvent =
  | { kind: "add"; path: string }
  | { kind: "change"; path: string }
  | { kind: "unlink"; path: string };

export type RunOptions = Readonly<{
  watch?: boolean;
  dryRun?: boolean;
  only?: readonly StageName[];
  /**
   * Skip stages marked `manualOnly` unless `only` names them explicitly. This is
   * the default for every path — CLI, dev server and watch alike — so a save
   * never pays for a check whose answer is only wanted before a push. Opt in
   * with `--with-manual`.
   */
  skipManual?: boolean;
  verbose?: boolean;
  onProgress?: (outcome: StageOutcome) => void;
  /** Every step of the run as it happens, for a live view (the dev server's build badge). */
  onEvent?: (event: BuildEvent) => void;
  onWatchTick?: (eventsFlushed: number) => void;
}>;


export type RunResult = Readonly<{
  outcomes: readonly StageOutcome[];
  failed: number;
  /** Ctrl-C reached the run; stages were unwound rather than completed. */
  interrupted: boolean;
}>;
