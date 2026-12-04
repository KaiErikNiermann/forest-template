/**
 * How a build process is started (`node --import tsx src/build.ts …`), for
 * the dev server and the edit benchmark, which run one per edit.
 *
 * Starting it cost ~1.2 s before the build did anything: 0.4 s to start tsx
 * and 0.8 s to load the stages, most of it tsx reading its transform cache,
 * which it keeps in `$TMPDIR/tsx-<uid>` and never prunes. Shared by every
 * project and scratch forest on the machine, that directory had grown to
 * 192k entries. So a build gets a cache of its own (build/.cache/tsx-tmp),
 * emptied when it grows past `MAX_ENTRIES`, and Node's compile cache
 * (`NODE_COMPILE_CACHE`, compiled bytecode) next to it. Measured on this
 * forest (2026-12-02): loading the stages 811 -> ~300 ms, node+tsx 0.37 ->
 * 0.03 s. Both caches are keyed by content, so an edited stage is never served
 * stale.
 *
 * Dev rebuilds also render incrementally (FORESTER_INCREMENTAL, below).
 *
 * tsx finds its cache through TMPDIR, so the build is started with TMPDIR
 * pointed at it, and `restoreTmpdir` (first thing in src/build.ts) puts the
 * real one back for the tools the build runs.
 */
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import * as path from "node:path";

/** Past this many cached transforms the cache is dropped and refilled: a few code edits' worth. */
const MAX_ENTRIES = 20_000;
/** What the build was started with as TMPDIR ("" for none), for `restoreTmpdir`. */
const REAL_TMPDIR = "FORESTER_REAL_TMPDIR";

const tsxTmp = (root: string): string => path.join(root, "build", ".cache", "tsx-tmp");

/** Empty the build's tsx cache when it has grown past MAX_ENTRIES. */
const pruneTsxCache = (root: string): void => {
  const dir = tsxTmp(root);
  let entries = 0;
  try {
    for (const sub of readdirSync(dir)) entries += readdirSync(path.join(dir, sub)).length;
  } catch { return; /* no cache yet */ }
  if (entries > MAX_ENTRIES) rmSync(dir, { recursive: true, force: true });
};

export interface BuildProcess {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

/** The command line and environment that run `src/build.ts` with `args` in the forest at `root`. */
export const buildProcess = (root: string, args: readonly string[]): BuildProcess => {
  pruneTsxCache(root);
  mkdirSync(tsxTmp(root), { recursive: true });
  return {
    command: process.execPath,
    args: ["--import", "tsx", "src/build.ts", ...args],
    env: {
      ...process.env,
      TMPDIR: tsxTmp(root),
      [REAL_TMPDIR]: process.env["TMPDIR"] ?? "",
      NODE_COMPILE_CACHE: path.join(root, "build", ".cache", "node-compile"),
      // Rebuilds after an edit render only the pages whose recorded reads changed
      // (stages/forester.ts): 2.5 -> 1.45 s for forester on a one-formula edit
      // (bench-edit, 2026-12-02). `just build` and CI keep the full render, the
      // reference the incremental one is fuzzed against. FORESTER_INCREMENTAL=0
      // in the environment turns it off here too.
      FORESTER_INCREMENTAL: process.env["FORESTER_INCREMENTAL"] ?? "1",
    },
  };
};

/** In a build started by `buildProcess`: give the tools it runs the TMPDIR it was started with. */
export const restoreTmpdir = (): void => {
  const real = process.env[REAL_TMPDIR];
  if (real === undefined) return;
  if (real === "") delete process.env["TMPDIR"];
  else process.env["TMPDIR"] = real;
  delete process.env[REAL_TMPDIR];
};
