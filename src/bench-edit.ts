/**
 * How long one small edit takes to reach the page, in a copy of the forest: a
 * warm build, then `--runs` edits of one formula in `--tree`, each followed by
 * the build the dev server runs (src/build.ts --skip-manual). Prints, per
 * edit, the time from the build's start to the end of publish (when the dev
 * server swaps the page in) and to the build's exit, and every stage that ran.
 *
 * The edit changes the tree's first formula (`#{…}`, or else the first premise
 * of an \inferrule), so every page that shows
 * the tree (it and everything transcluding it) changes, as a real edit would.
 * The copy (reflinked, `--work`) is made once and reused; the code under test is
 * copied in again on each run, so a change to src/ is measured without
 * recopying. Run it under pm, which also records the peak memory.
 *
 *   pnpm exec tsx src/bench-edit.ts --tree 0007 --runs 3 [--fresh]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import * as path from "node:path";
import type { BuildEvent } from "./build/build-run";
import { buildProcess } from "./build/spawn-build";
import { reflinkCopy } from "./lib/reflink";

const REPO = path.resolve(__dirname, "..");
/** Not copied: other experiments, dependencies (linked instead), test output, history, local logs. */
const SKIP = new Set([".scratch", "node_modules", "test-results", ".git", "LOG.md", ".remember"]);

interface Options { readonly tree: string; readonly runs: number; readonly work: string; readonly fresh: boolean }

const parse = (argv: readonly string[]): Options => {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv[i + 1];
  };
  const runs = Number(value("--runs") ?? "3");
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs takes a positive integer, not ${value("--runs") ?? ""}`);
  return {
    tree: value("--tree") ?? "0007",
    runs,
    work: path.resolve(value("--work") ?? path.join(REPO, ".scratch", "bench-edit")),
    fresh: argv.includes("--fresh"),
  };
};

/** The whole project, reflinked, with node_modules linked rather than copied. */
const makeCopy = (forest: string): void => {
  rmSync(forest, { recursive: true, force: true });
  mkdirSync(forest, { recursive: true });
  for (const entry of readdirSync(REPO)) if (!SKIP.has(entry)) reflinkCopy(path.join(REPO, entry), path.join(forest, entry));
  rmSync(path.join(forest, "theme", "dev", "node_modules"), { recursive: true, force: true });
  symlinkSync(path.join(REPO, "node_modules"), path.join(forest, "node_modules"));
  symlinkSync(path.join(REPO, "theme", "dev", "node_modules"), path.join(forest, "theme", "dev", "node_modules"));
};

/** The code under test, copied in again. */
const syncCode = (forest: string): void => {
  rmSync(path.join(forest, "src"), { recursive: true, force: true });
  reflinkCopy(path.join(REPO, "src"), path.join(forest, "src"));
};

/** What the edit adds, distinctive enough not to be in a tree already. */
const MARK = (n: number): string => String.raw`{\scriptstyle x_{${n}}}+`;
const MARKED = /\{\\scriptstyle x_\{\d+\}\}\+/;
/** The first formula: an inline or display `#{`, else the first premise of an \inferrule (0007 has only those). */
const FIRST_FORMULA = /#\{|\\inferrule\*?(?:\[[^\]\n]*\])?\{\n[ \t]*/;

/** Change one formula of the tree: the previous run's mark, or the first formula, gets a new mark. */
const editFormula = (file: string, n: number): void => {
  const text = readFileSync(file, "utf8");
  let next: string;
  if (MARKED.test(text)) next = text.replace(MARKED, MARK(n));
  else if (FIRST_FORMULA.test(text)) next = text.replace(FIRST_FORMULA, (at) => `${at}${MARK(n)}`);
  else throw new Error(String.raw`${file} has no #{…} formula or \inferrule premise to edit`);
  writeFileSync(file, next);
};

interface Timing { readonly toPublish: number | null; readonly toExit: number; readonly ran: readonly (readonly [string, number, number])[] }

/** One build as the dev server runs it, timing each stage's end from the build's start. */
const build = (forest: string): Promise<Timing> => new Promise((resolve, reject) => {
  const t0 = performance.now();
  const build = buildProcess(forest, ["--skip-manual", "--events-fd", "3"]);
  const child = spawn(build.command, build.args, {
    cwd: forest,
    env: build.env, stdio: ["ignore", "ignore", "inherit", "pipe"],
  });
  const ran: [string, number, number][] = [];
  let toPublish: number | null = null;
  const events = child.stdio[3];
  if (events === null || events === undefined || !("on" in events)) { reject(new Error("no events pipe")); return; }
  createInterface({ input: events as NodeJS.ReadableStream }).on("line", (line) => {
    const at = Math.round(performance.now() - t0);
    const e = JSON.parse(line) as BuildEvent;
    if (e.type !== "end") return;
    if (e.name === "publish") toPublish = at;
    if (e.outcome === "ran" || e.outcome === "failed") ran.push([e.name, at, e.durationMs]);
  });
  child.on("error", reject);
  child.on("close", (code) => {
    if (code !== 0) { reject(new Error(`build exited ${code ?? "by a signal"}`)); return; }
    resolve({ toPublish, toExit: Math.round(performance.now() - t0), ran });
  });
});

const main = async (): Promise<void> => {
  const o = parse(process.argv.slice(2));
  const forest = path.join(o.work, "forest");
  if (o.fresh || !existsSync(path.join(forest, "forest.toml"))) makeCopy(forest);
  syncCode(forest);
  const file = path.join(forest, "trees", `${o.tree}.tree`);
  if (!existsSync(file)) throw new Error(`no tree ${o.tree} in the copy`);
  const log = path.join(o.work, "results.jsonl");
  await build(forest); // warm: whatever the code change invalidated is rebuilt here, not in the timed runs
  for (let run = 1; run <= o.runs; run += 1) {
    editFormula(file, Date.now() % 100_000);
    const t = await build(forest);
    appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), tree: o.tree, run, ...t })}\n`);
    console.log(`${o.tree} edit ${run}: to publish end ${t.toPublish ?? "-"} ms; to exit ${t.toExit} ms`);
    for (const [name, at, ms] of t.ran) console.log(`  ${String(at).padStart(6)} ms  ${name.padEnd(18)} ${ms} ms`);
  }
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
