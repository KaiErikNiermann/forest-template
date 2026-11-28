/**
 * Soundness check for forester's incremental render (`forester build
 * --incremental`): two copies of a forest get the same random edits, one is
 * built incrementally and the other with the full render, and after every
 * build every output file must be byte-identical. A build with nothing
 * changed must render no pages. Edits that make the full build fail are
 * undone in both copies (and the incremental build must fail too).
 *
 *   pnpm exec tsx scripts/forester-incremental-check.ts [--steps 200] [--seed 1]
 *     [--forest .] [--work .scratch/incremental-check] [--forester forester]
 *     [--flag --incremental]   (--flag "" builds both in full: a check of the harness)
 *
 * Writes <work>/log.jsonl (one line per step: the edits, both builds' wall
 * time and peak memory, pages rendered) and exits 1 at the first divergence,
 * naming the files that differ and the seed and step to reproduce it.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { reflinkCopy } from "./lib/reflink";
import * as path from "node:path";

interface Options {
  readonly steps: number;
  readonly seed: number;
  readonly forest: string;
  readonly work: string;
  readonly forester: string;
  /** The flag that selects the incremental render; empty builds both copies in full (a check of this harness). */
  readonly flag: string;
}

const parseArgs = (argv: readonly string[]): Options => {
  const get = (name: string, fallback: string): string => {
    const at = argv.indexOf(`--${name}`);
    return at === -1 ? fallback : (argv[at + 1] ?? fallback);
  };
  return {
    steps: Number(get("steps", "200")),
    seed: Number(get("seed", "1")),
    forest: path.resolve(get("forest", ".")),
    work: path.resolve(get("work", ".scratch/incremental-check")),
    forester: get("forester", "forester"),
    flag: get("flag", "--incremental"),
  };
};

/** mulberry32: a small seeded PRNG, so a failing run can be replayed. */
const prng = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D_2B_79_F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

// ---- the two copies and their builds

interface Build {
  readonly ok: boolean;
  readonly ms: number;
  /** Peak resident memory, KiB (GNU time). */
  readonly maxRssKiB: number;
  /** Pages the incremental render rendered and how many it had, when it said. */
  readonly rendered: { readonly pages: number; readonly of: number } | null;
  readonly stderr: string;
}

const build = (dir: string, forester: string, flag: string | null): Build => {
  const args = ["-f", "%M", forester, "build", "--no-theme", "--persist-tex", ...(flag === null || flag === "" ? [] : [flag]), "forest.toml"];
  const t0 = performance.now();
  const r = spawnSync("/usr/bin/time", args, { cwd: dir, encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 });
  const ms = Math.round(performance.now() - t0);
  const out = `${r.stdout}\n${r.stderr}`;
  const rss = /(\d+)\s*$/.exec(r.stderr.trimEnd());
  const rendered = /[Rr]endered (\d+) of (\d+) page/.exec(out);
  return {
    ok: r.status === 0,
    ms,
    maxRssKiB: rss?.[1] === undefined ? 0 : Number(rss[1]),
    rendered: rendered === null ? null : { pages: Number(rendered[1]), of: Number(rendered[2]) },
    stderr: r.stderr.slice(-3000),
  };
};

/** Every file under `dir`, relative, sorted. */
const listFiles = (dir: string, rel = ""): string[] => {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const r = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), r));
    else out.push(r);
  }
  return out.sort();
};

/** The output files that differ between the two copies (missing on one side included). */
const compareOutputs = (a: string, b: string): string[] => {
  const left = listFiles(path.join(a, "output"));
  const right = listFiles(path.join(b, "output"));
  const all = [...new Set([...left, ...right])].sort();
  const differ: string[] = [];
  for (const f of all) {
    const pa = path.join(a, "output", f);
    const pb = path.join(b, "output", f);
    if (!existsSync(pa) || !existsSync(pb)) { differ.push(`${f} (only in ${existsSync(pa) ? "incremental" : "full"})`); continue; }
    if (statSync(pa).size !== statSync(pb).size || !readFileSync(pa).equals(readFileSync(pb))) differ.push(f);
  }
  return differ;
};

// ---- edits: each reads one copy's tree, computes the new text, and writes it to both

type Files = Map<string, string | null>; // tree path (relative) → new content, null = delete

interface Edit { readonly kind: string; readonly file: string; readonly note: string; readonly files: Files }

const treeFiles = (dir: string): string[] => listFiles(path.join(dir, "trees")).filter((f) => f.endsWith(".tree")).map((f) => `trees/${f}`);
const addressOf = (file: string): string => path.basename(file, ".tree");
const pick = <T>(rand: () => number, xs: readonly T[]): T | undefined => xs[Math.floor(rand() * xs.length)];

/** Replace the `n`th match of `re` (0-based among matches) via `f`; null when there is none. */
const replaceNth = (text: string, re: RegExp, n: number, f: (m: RegExpMatchArray & { index: number }) => string): string | null => {
  // `re` is a global literal at every call (matchAll requires the g flag).
  const matches = [...text.matchAll(re)];
  const m = matches[n % Math.max(1, matches.length)];
  if (m === undefined) return null;
  return text.slice(0, m.index) + f(m) + text.slice(m.index + m[0].length);
};

/** What an edit is computed from: one copy's state, the PRNG, a tag unique to the edit. */
interface Ctx {
  readonly dir: string;
  readonly rand: () => number;
  readonly step: number;
  readonly files: readonly string[];
  readonly file: string;
  readonly text: string;
  readonly other: string | undefined;
  readonly n: number;
}

const editOf = (c: Ctx, kind: string, next: string | null, note: string): Edit | null =>
  next === null || next === c.text ? null : { kind, file: c.file, note, files: new Map([[c.file, next]]) };

/** `text` with `line` inserted after its title line (or at the top when it has none). */
const afterTitle = (text: string, line: string): string =>
  replaceNth(text, /\\title\{[^\n]*\n/g, 0, (m) => `${m[0]}${line}\n`) ?? `${line}\n${text}`;

const TAXA = ["Definition", "Theorem", "Lemma", "Example", "Note"] as const;
const MACROS = "trees/base-macros.tree";
const DEM_STRONG = String.raw`\def\dem[body]{\strong{\body}}`;
const DEM_EM = String.raw`\def\dem[body]{\em{\body}}`;

/** Each kind of edit: from a copy's state to the files it writes, or null when it does not apply. */
const EDITS: Readonly<Record<string, (c: Ctx) => Edit | null>> = {
  prose: (c) => editOf(c, "prose", replaceNth(c.text, /\\p\{/g, c.n, (m) => `${m[0]}fz${c.step} `), "word into a paragraph"),
  math: (c) => editOf(c, "math", replaceNth(c.text, /#\{/g, c.n, (m) => `${m[0]}z_{${c.step}} + `), "term into inline math"),
  title: (c) => editOf(c, "title", replaceNth(c.text, /\\title\{/g, 0, (m) => `${m[0]}fz${c.step} `), "title prefix"),
  taxon: (c) => {
    const to = pick(c.rand, TAXA)!;
    const replaced = replaceNth(c.text, /\\taxon\{[^}]*\}/g, 0, () => String.raw`\taxon{` + to + "}");
    return editOf(c, "taxon", replaced ?? replaceNth(c.text, /\\title\{[^\n]*\n/g, 0, (m) => `${m[0]}\\taxon{${to}}\n`), `taxon ${to}`);
  },
  "link-add": (c) => (c.other === undefined ? null : editOf(c, "link-add", `${c.text.trimEnd()}\n\n\\p{See [[${addressOf(c.other)}]].}\n`, `link to ${addressOf(c.other)}`)),
  "link-remove": (c) => editOf(c, "link-remove", replaceNth(c.text, /\[\[([^\]]+)\]\]/g, c.n, (m) => m[1] ?? ""), "a link made plain text"),
  "transclude-add": (c) => (c.other === undefined ? null : editOf(c, "transclude-add", `${c.text.trimEnd()}\n\n\\transclude{${addressOf(c.other)}}\n`, `transclude ${addressOf(c.other)}`)),
  "transclude-remove": (c) => editOf(c, "transclude-remove", replaceNth(c.text, /\\transclude\{[^}]*\}\n?/g, c.n, () => ""), "a transclusion removed"),
  "tree-add": (c) => {
    const name = `trees/fz-${c.step}.tree`;
    const target = c.other === undefined ? "index" : addressOf(c.other);
    const body = `\\title{Fuzz ${c.step}}\n\\taxon{Note}\n\\import{base-macros}\n\n\\p{A tree added by the fuzzer, linking [[${target}]], with #{x_{${c.step}}}.}\n`;
    const files: Files = new Map([[name, body]]);
    if (c.rand() < 0.5) files.set(c.file, `${c.text.trimEnd()}\n\n\\transclude{fz-${c.step}}\n`);
    return { kind: "tree-add", file: name, note: files.size > 1 ? `new tree, transcluded from ${c.file}` : "new tree", files };
  },
  "tree-delete": (c) => {
    const fuzzed = c.files.filter((f) => path.basename(f).startsWith("fz-"));
    const real = c.files.filter((f) => !f.includes("macros") && !f.includes("preamble") && !f.endsWith("index.tree"));
    const victim = pick(c.rand, fuzzed.length > 0 && c.rand() < 0.8 ? fuzzed : real);
    return victim === undefined ? null : { kind: "tree-delete", file: victim, note: "tree deleted", files: new Map([[victim, null]]) };
  },
  macro: (c) => {
    if (!c.files.includes(MACROS)) return null;
    const src = readFileSync(path.join(c.dir, MACROS), "utf8");
    const next = src.includes(DEM_STRONG) ? src.replace(DEM_STRONG, DEM_EM) : src.replace(DEM_EM, DEM_STRONG);
    return next === src ? null : { kind: "macro", file: MACROS, note: String.raw`\dem's definition flipped`, files: new Map([[MACROS, next]]) };
  },
  date: (c) => {
    const d = String.raw`\date{2026-11-` + String(1 + (c.step % 28)).padStart(2, "0") + "}";
    const replaced = replaceNth(c.text, /\\date\{[^}]*\}/g, 0, () => d);
    return editOf(c, "date", replaced ?? replaceNth(c.text, /\\title\{[^\n]*\n/g, 0, (m) => `${m[0]}${d}\n`), d);
  },
  // Metadata that reaches other pages through queries (tags, authors: the backmatter's
  // contributions and related) and through frontmatter (numbers, metas).
  "tag-add": (c) => editOf(c, "tag-add", afterTitle(c.text, String.raw`\tag{fz` + String(c.step % 3) + "}"), "tag added"),
  "tag-remove": (c) => editOf(c, "tag-remove", replaceNth(c.text, /\\tag\{[^}]*\}\n?/g, c.n, () => ""), "a tag removed"),
  "author-add": (c) => (c.other === undefined ? null : editOf(c, "author-add", afterTitle(c.text, String.raw`\author{` + addressOf(c.other) + "}"), `author ${addressOf(c.other)}`)),
  "number-set": (c) => editOf(c, "number-set", afterTitle(c.text, String.raw`\number{` + String(c.step % 9) + "}"), "number set"),
  meta: (c) => {
    const m = String.raw`\meta{fz}{v` + String(c.step) + "}";
    return editOf(c, "meta", replaceNth(c.text, /\\meta\{fz\}\{[^}]*\}/g, 0, () => m) ?? afterTitle(c.text, m), m);
  },
  // Inline subtrees: their own addresses, cached mainmatters, and titles other pages show.
  "subtree-add": (c) => editOf(c, "subtree-add", `${c.text.trimEnd()}\n\n\\subtree[fz-sub-${c.step}]{\\title{Sub ${c.step}}\n\\p{A subtree with #{s_{${c.step}}}.}\n}\n`, "inline subtree added"),
  "subtree-title": (c) => editOf(c, "subtree-title", replaceNth(c.text, /\\subtree\[[^\]]*\]\{\s*\\title\{/g, c.n, (m) => `${m[0]}fz${c.step} `), "an inline subtree's title"),
  "ref-add": (c) => (c.other === undefined ? null : editOf(c, "ref-add", `${c.text.trimEnd()}\n\n\\p{As in \\ref{${addressOf(c.other)}}.}\n`, `ref to ${addressOf(c.other)}`)),
  figure: (c) => editOf(c, "figure", replaceNth(c.text, /\\to\b|\\rightarrow\b/g, c.n, (m) => (m[0] === String.raw`\to` ? String.raw`\rightarrow` : String.raw`\to`)), "an arrow in a figure or formula"),
};

const makeEdit = (dir: string, rand: () => number, step: number): Edit | null => {
  const files = treeFiles(dir);
  const file = pick(rand, files.filter((f) => !f.includes("macros") && !f.includes("preamble")));
  if (file === undefined) return null;
  const c: Ctx = {
    dir, rand, step, files, file,
    text: readFileSync(path.join(dir, file), "utf8"),
    other: pick(rand, files.filter((f) => f !== file)),
    n: Math.floor(rand() * 8),
  };
  const kind = pick(rand, Object.keys(EDITS))!;
  return EDITS[kind]?.(c) ?? null;
};

const applyFiles = (dirs: readonly string[], files: Files): Files => {
  const before: Files = new Map();
  for (const [rel, content] of files) {
    const first = path.join(dirs[0]!, rel);
    before.set(rel, existsSync(first) ? readFileSync(first, "utf8") : null);
    for (const dir of dirs) {
      const abs = path.join(dir, rel);
      if (content === null) { if (existsSync(abs)) unlinkSync(abs); } else { mkdirSync(path.dirname(abs), { recursive: true }); writeFileSync(abs, content); }
    }
  }
  return before;
};

// ---- the run

const copyForest = (from: string, to: string): void => {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const copy = reflinkCopy;
  for (const entry of ["trees", "assets", "forest.toml", "references.bib"]) {
    if (existsSync(path.join(from, entry))) copy(path.join(from, entry), path.join(to, entry));
  }
  // The figure cache, so the first build does not compile every figure.
  if (existsSync(path.join(from, "build", "resources"))) copy(path.join(from, "build", "resources"), path.join(to, "build", "resources"));
};

/** One run's state: the options, the two copies, the log, counts. */
interface Run {
  readonly o: Options;
  readonly rand: () => number;
  readonly full: string;
  readonly incr: string;
  readonly logFile: string;
  applied: number;
  undone: number;
}

const log = (run: Run, entry: object): void => { appendFileSync(run.logFile, `${JSON.stringify(entry)}\n`); };

/** Report a divergence; returns the exit code. */
const diverged = (run: Run, step: number, why: string, differ: readonly string[]): number => {
  console.error(`DIVERGED at step ${step} (seed ${run.o.seed}): ${why}`);
  for (const f of differ.slice(0, 20)) console.error(`  ${f}`);
  console.error(`log: ${run.logFile}; copies: ${run.full} ${run.incr}`);
  return 1;
};

/** Apply one to three random edits to both copies (none every tenth step); returns them with their undo. */
const editBoth = (run: Run, step: number, count: number): { edits: Edit[]; undo: Files[] } => {
  const edits: Edit[] = [];
  const undo: Files[] = [];
  for (let k = 0; k < count; k += 1) {
    const e = makeEdit(run.full, run.rand, step * 10 + k);
    if (e === null) continue;
    undo.push(applyFiles([run.full, run.incr], e.files));
    edits.push(e);
  }
  return { edits, undo };
};

/** One step: edit, build both, undo what the forest rejects, compare; an exit code on failure, else null. */
const runStep = (run: Run, step: number): number | null => {
  const count = step % 10 === 0 ? 0 : 1 + Math.floor(run.rand() * 3);
  const { edits, undo } = editBoth(run, step, count);
  const fb = build(run.full, run.o.forester, null);
  const ib = build(run.incr, run.o.forester, run.o.flag);
  log(run, { step, edits: edits.map((e) => ({ kind: e.kind, file: e.file, note: e.note })), full: { ...fb, stderr: undefined }, incremental: { ...ib, stderr: undefined } });
  if (fb.ok !== ib.ok) return diverged(run, step, `the full build ${fb.ok ? "passed" : "failed"} and the incremental one ${ib.ok ? "passed" : "failed"}\n${fb.stderr}\n${ib.stderr}`, []);
  if (fb.ok) {
    run.applied += edits.length;
  } else {
    // An edit the forest does not accept: undo it in both, last first, and build both again.
    for (let u = undo.length - 1; u >= 0; u -= 1) applyFiles([run.full, run.incr], undo[u]!);
    run.undone += edits.length;
    if (!build(run.full, run.o.forester, null).ok || !build(run.incr, run.o.forester, run.o.flag).ok) {
      console.error(`could not recover after undoing step ${step}`);
      return 1;
    }
  }
  const differ = compareOutputs(run.incr, run.full);
  if (differ.length > 0) return diverged(run, step, `outputs differ after ${edits.map((e) => `${e.kind} ${e.file}`).join(", ") || "no edit"}`, differ);
  if (count === 0 && ib.rendered !== null && ib.rendered.pages !== 0) return diverged(run, step, `a build with nothing changed rendered ${ib.rendered.pages} pages`, []);
  return null;
};

const main = (): number => {
  const o = parseArgs(process.argv.slice(2));
  const run: Run = {
    o, rand: prng(o.seed), full: path.join(o.work, "full"), incr: path.join(o.work, "incremental"),
    logFile: path.join(o.work, "log.jsonl"), applied: 0, undone: 0,
  };
  copyForest(o.forest, run.full);
  copyForest(o.forest, run.incr);
  writeFileSync(run.logFile, "");
  const f0 = build(run.full, o.forester, null);
  const i0 = build(run.incr, o.forester, o.flag);
  log(run, { step: 0, kind: "initial", full: f0, incremental: i0 });
  if (!f0.ok || !i0.ok) { console.error(`initial build failed:\n${f0.stderr}\n${i0.stderr}`); return 1; }
  const differ = compareOutputs(run.incr, run.full);
  if (differ.length > 0) return diverged(run, 0, "the first builds differ", differ);
  for (let step = 1; step <= o.steps; step += 1) {
    const failed = runStep(run, step);
    if (failed !== null) return failed;
    if (step % 10 === 0) console.log(`step ${step}: ${run.applied} edits applied, ${run.undone} undone, outputs identical`);
  }
  console.log(`OK: ${o.steps} steps, ${run.applied} edits applied, ${run.undone} undone (rejected by forester), every output identical (seed ${o.seed})`);
  return 0;
};

process.exitCode = main();
