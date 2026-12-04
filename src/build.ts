#!/usr/bin/env tsx
/**
 * src/build.ts — single entrypoint for the static-site build.
 *
 *   tsx src/build.ts                # full build
 *   tsx src/build.ts --watch        # watch + auto-rebuild affected stages
 *   tsx src/build.ts --dry-run      # print plan + predicted cache hits
 *   tsx src/build.ts --only verso   # comma-separated subset
 *   tsx src/build.ts --with-manual  # also run manual-only stages (math-layout)
 *   tsx src/build.ts --graph        # emit graphviz dot
 *   tsx src/build.ts --verbose      # stream subprocess stdout
 *   tsx src/build.ts --events-fd 3  # also write each BuildEvent as a JSON line to fd 3
 *                                       # (the dev server's live build view reads it)
 */
import { writeSync } from "node:fs";
import * as path from "node:path";
import { match, P } from "ts-pattern";
import { printDryRun, printGraph, runRegistry } from "./build/executor";
import { stages } from "./build/registry";
import { restoreTmpdir } from "./build/spawn-build";
import { ALL_STAGE_NAMES, type BuildEvent, type RunOptions, type StageName } from "./build/types";
import { watch } from "./build/watch";

type Cli = Readonly<{
  mode: "build" | "watch" | "dry-run" | "graph";
  only: readonly StageName[] | null;
  skipManual: boolean;
  verbose: boolean;
  /** A file descriptor to write BuildEvents to, one JSON object per line. */
  eventsFd: number | null;
}>;

const STAGE_NAMES_SET = new Set<string>(ALL_STAGE_NAMES);

const parseOnly = (raw: string): readonly StageName[] => {
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!STAGE_NAMES_SET.has(p)) {
      throw new Error(`unknown stage in --only: "${p}" (valid: ${ALL_STAGE_NAMES.join(", ")})`);
    }
  }
  return parts as StageName[];
};

const parseArgv = (argv: readonly string[]): Cli => {
  let mode: Cli["mode"] = "build";
  let only: readonly StageName[] | null = null;
  // Manual-only stages are opt-in: they are advisory checks that cost orders of
  // magnitude more than the rest of the build, so an edit→rebuild loop must not
  // pay for them. `--only <stage>` still names one explicitly.
  let skipManual = true;
  let verbose = false;
  let eventsFd: number | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === undefined) continue;
    switch (a) {
    case "--watch": {
    mode = "watch";
    break;
    }
    case "--dry-run": {
    mode = "dry-run";
    break;
    }
    case "--graph": {
    mode = "graph";
    break;
    }
    case "--with-manual": {
    skipManual = false;
    break;
    }
    // Accepted for compatibility — skipping is now the default.
    case "--skip-manual": {
    skipManual = true;
    break;
    }
    case "--verbose": 
    case "-v": {
    verbose = true;
    break;
    }
    case "--events-fd": {
      const fd = Number(argv[i + 1]);
      if (!Number.isInteger(fd) || fd < 3) throw new Error("--events-fd needs a file descriptor of 3 or more");
      eventsFd = fd;
      i += 1;
      break;
    }
    case "--only": {
      const next = argv[i + 1];
      if (next === undefined) throw new Error("--only requires a comma-separated argument");
      only = parseOnly(next);
      i += 1;
    
    break;
    }
    default: { if (a.startsWith("--only=")) {
      only = parseOnly(a.slice("--only=".length));
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
    }
    }
  }
  return { mode, only, skipManual, verbose, eventsFd };
};

const main = async (): Promise<number> => {
  // The TMPDIR this process was started with points at its tsx cache (spawn-build.ts): the tools it runs get the real one.
  restoreTmpdir();
  const root = path.resolve(__dirname, "..");
  const cli = parseArgv(process.argv.slice(2));
  const { eventsFd } = cli;
  const writeEvent = eventsFd === null
    ? null
    : (event: BuildEvent): void => {
      // A reader that went away must not fail the build it was only watching.
      try { writeSync(eventsFd, `${JSON.stringify(event)}\n`); } catch { /* reader gone */ }
    };
  const baseOpts: RunOptions = {
    verbose: cli.verbose,
    skipManual: cli.skipManual,
    ...(cli.only === null ? {} : { only: cli.only }),
    ...(writeEvent === null ? {} : { onEvent: writeEvent }),
  };

  return match(cli.mode)
    .with("graph", () => {
      printGraph(stages);
      return 0;
    })
    .with("dry-run", async () => {
      await printDryRun(root, stages);
      return 0;
    })
    .with("watch", async () => {
      // Run once first, then watch.
      const result = await runRegistry(root, stages, baseOpts);
      if (result.interrupted) return 130;
      if (result.failed > 0) {
        process.stderr.write("initial build had failures; entering watch anyway\n");
      }
      await watch(root, stages, baseOpts);
      return 0; // unreachable in normal flow
    })
    .with("build", async () => {
      const result = await runRegistry(root, stages, baseOpts);
      if (result.interrupted) return 130;
      return result.failed > 0 ? 1 : 0;
    })
    .with(P.string, () => {
      throw new Error(`unreachable mode`);
    })
    .exhaustive();
};

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`build orchestrator crashed: ${error instanceof Error ? error.message : String(error)}\n`);
    if (error instanceof Error && error.stack) process.stderr.write(error.stack + "\n");
    process.exit(2);
  },
);

/** Re-export for server.ts integration. */
export { runRegistry } from "./build/executor";
export { stages } from "./build/registry";
export type { RunOptions, RunResult, StageOutcome } from "./build/types";
