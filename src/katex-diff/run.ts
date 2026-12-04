/**
 * Render every distinct formula of the built forest with two KaTeX versions and
 * classify what changed. Run: `just katex-diff OLD NEW` (e.g. `0.16.47 0.19.1`).
 *
 * The formulas are the ones the build renders: every `tex` node of the published
 * pages' XML (output/notes/**\/index.xml, read with katex-check's own extraction),
 * so build a forest first. Each version is installed into .scratch/katex-diff/<version>
 * with pnpm and rendered with the build's settings (compare.ts). Writes
 * .scratch/katex-diff/<OLD>-<NEW>.json (every difference, with the pages using it)
 * and prints the counts per class and one example of each.
 *
 * Read-only on trees/ and output/.
 */
import { execFileSync } from "node:child_process";
import { compareVisually } from "./visual";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { glob } from "node:fs/promises";
import { extractPage } from "../build/stages/katex-check";
import { compareRenderings, loadKatex, renderFormula, type Comparison, type Formula, type KatexApi, type Rendering, type Verdict } from "./compare";

const root = path.resolve(__dirname, "..", "..");
const work = path.join(root, ".scratch", "katex-diff");

const install = (version: string): string => {
  const dir = path.join(work, version);
  if (!existsSync(path.join(dir, "node_modules", "katex"))) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "package.json"), '{"private":true}\n');
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- pnpm on PATH, as for every other script here
    execFileSync("pnpm", ["add", `katex@${version}`], { cwd: dir, stdio: "inherit" });
  }
  return dir;
};

const collect = async (): Promise<Formula[]> => {
  const uses = new Map<string, Set<string>>();
  for await (const rel of glob("output/notes/**/index.xml", { cwd: root })) {
    const page = rel.replace(/^output\/notes\//, "").replace(/\/index\.xml$/, "") || "index";
    for (const key of extractPage(readFileSync(path.join(root, rel), "utf8")).keys()) {
      const pages = uses.get(key) ?? new Set<string>();
      pages.add(page);
      uses.set(key, pages);
    }
  }
  // Keys are "<D|I> <tex>" (katex-check's formulaKey).
  return [...uses].sort(([a], [b]) => a.localeCompare(b)).map(([key, pages]) => ({
    tex: key.slice(2), display: key.startsWith("D"), pages: [...pages].sort(),
  }));
};

interface Difference {
  readonly formula: Formula;
  readonly comparison: Comparison;
  readonly before: Rendering;
  readonly after: Rendering;
}

/**
 * With a third argument, a git revision: also photograph every formula under the stylesheet
 * `theme/style.css` had at git revision OLD_CSS_REV (with the old KaTeX's markup)
 * and under the current one (with the new KaTeX's), and list the cells that differ.
 */
const visual = async (oldRev: string, formulas: readonly Formula[], before: KatexApi, after: KatexApi): Promise<void> => {
  const oldCss = path.join(work, "style-old.css");
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- git on PATH, as for every other script here
  writeFileSync(oldCss, execFileSync("git", ["show", `${oldRev}:theme/style.css`], { cwd: root, maxBuffer: 1 << 26 }));
  const html = (katex: KatexApi): { html: string }[] => formulas.map((f) => ({ html: renderFormula(katex, f).html }));
  const dir = path.join(work, "visual");
  const fonts = path.join(root, "theme", "fonts");
  const differences = await compareVisually(
    { name: "old", css: oldCss, fonts, cells: html(before) },
    { name: "new", css: path.join(root, "theme", "style.css"), fonts, cells: html(after) },
    dir,
  );
  console.log(`\nvisual: ${differences.length} of ${formulas.length} formula(s) look different`);
  for (const d of differences.slice(0, 20)) {
    console.log(`  ${d.reason} ${d.oldSize} -> ${d.newSize}  ${formulas[d.index]!.tex.replaceAll(/\s+/g, " ").slice(0, 100)}  (${formulas[d.index]!.pages[0]})`);
  }
  writeFileSync(path.join(dir, "differences.json"), `${JSON.stringify(differences.map((d) => ({ ...d, tex: formulas[d.index]!.tex, pages: formulas[d.index]!.pages })), null, 1)}\n`);
};

const main = async (): Promise<void> => {
  const [oldVersion, newVersion, oldRev] = process.argv.slice(2);
  if (oldVersion === undefined || newVersion === undefined) throw new Error("usage: run.ts OLD NEW [GIT_REV_OF_OLD_STYLESHEET]");
  const before = loadKatex(install(oldVersion));
  const after = loadKatex(install(newVersion));
  const formulas = await collect();
  console.log(`${formulas.length} distinct formulas, KaTeX ${before.version} against ${after.version}`);

  const counts = new Map<Verdict, number>();
  const diagnostics = { changed: 0 };
  const differences: Difference[] = [];
  for (const formula of formulas) {
    const a = renderFormula(before, formula);
    const b = renderFormula(after, formula);
    const comparison = compareRenderings(a, b);
    counts.set(comparison.verdict, (counts.get(comparison.verdict) ?? 0) + 1);
    if (comparison.diagnosticsChanged) diagnostics.changed += 1;
    if (comparison.verdict !== "identical" || comparison.diagnosticsChanged) differences.push({ formula, comparison, before: a, after: b });
  }

  const out = path.join(work, `${oldVersion}-${newVersion}.json`);
  writeFileSync(out, `${JSON.stringify({ oldVersion, newVersion, formulas: formulas.length, counts: Object.fromEntries(counts), diagnosticsChanged: diagnostics.changed, differences }, null, 1)}\n`);
  for (const [verdict, n] of [...counts].sort()) console.log(`  ${verdict.padEnd(14)} ${n}`);
  console.log(`  diagnostics differ in ${diagnostics.changed} formula(s)`);

  const buckets = new Map<string, Difference[]>();
  for (const d of differences) {
    const key = d.comparison.signature ?? `${d.comparison.verdict}${d.comparison.diagnosticsChanged ? " + diagnostics" : ""}`;
    buckets.set(key, [...(buckets.get(key) ?? []), d]);
  }
  for (const [key, group] of [...buckets].sort((x, y) => y[1].length - x[1].length)) {
    if (key.startsWith("prefix-only") && !key.includes("diagnostics")) continue;
    const example = group[0]!;
    console.log(`\n[${group.length} formula(s)] ${key.slice(0, 600)}\n  e.g. ${example.formula.tex.replaceAll(/\s+/g, " ").slice(0, 120)}  (${example.formula.pages[0]})`);
  }
  console.log(`\nreport: ${path.relative(root, out)}`);
  if (oldRev !== undefined) await visual(oldRev, formulas, before, after);
};

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
