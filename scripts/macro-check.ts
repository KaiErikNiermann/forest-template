/**
 * scripts/macro-check.ts — report handrolled LaTeX that an existing macro covers.
 *
 *   just macro-check              report to stdout, exit 1 if anything is found
 *   just macro-check --json       also write build/macro-check.json
 *   just macro-check --notation   only the hits that cost a \notation hover
 *
 * The detection lives in @forester/core (macro-index.ts), shared with the VS Code
 * extension. This file is just I/O and presentation.
 *
 * A hit is a candidate, not a verdict — `\like` expands to `\mathcal{L}`, but most
 * `\mathcal{L}`s in this forest are first-order languages or spaces of linear maps.
 * Triage per macro; silence a legitimate one with a file-scoped pragma:
 *
 *   % macro-check: allow \mathbb{R}
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { buildInverseIndex, findHandrolls, lineOf, lineStarts, type Handroll } from "@forester/core";
import { makeGlob } from "./build/fs";

const ROOT = path.resolve(__dirname, "..");
const BASE_MACROS = path.join(ROOT, "trees", "base-macros.tree");
const OUT_REL = "build/macro-check.json";

interface FileHits {
  readonly file: string;
  readonly hits: readonly (Handroll & { line: number })[];
}

function report(files: readonly FileHits[], notationOnly: boolean): void {
  const byMacro = new Map<string, { entry: Handroll; sites: string[] }>();
  for (const { file, hits } of files) {
    for (const hit of hits) {
      const bucket = byMacro.get(hit.macro) ?? { entry: hit, sites: [] };
      bucket.sites.push(`${file}:${hit.line}`);
      byMacro.set(hit.macro, bucket);
    }
  }
  const rows = [...byMacro].sort((a, b) => b[1].sites.length - a[1].sites.length);
  for (const [macro, { entry, sites }] of rows) {
    const tag = entry.notation ? `  [notation ${entry.notation}]` : "";
    console.log(`  \\${macro.padEnd(10)} ${String(sites.length).padStart(4)}x  ${entry.expansion}${tag}`);
    for (const site of sites.slice(0, 6)) console.log(`       ${site}`);
    if (sites.length > 6) console.log(`       … +${sites.length - 6} more`);
  }
  const total = rows.reduce((n, [, v]) => n + v.sites.length, 0);
  const scope = notationOnly ? " (notation-bearing only)" : "";
  console.log(`\nmacro-check: ${total} handrolled occurrence(s) across ${rows.length} macro(s)${scope}`);
}

async function main(): Promise<void> {
  const notationOnly = process.argv.includes("--notation");
  const json = process.argv.includes("--json");

  if (!existsSync(BASE_MACROS)) {
    console.log("macro-check: no trees/base-macros.tree — nothing to check");
    return;
  }
  const index = buildInverseIndex(readFileSync(BASE_MACROS, "utf-8"));

  const files: FileHits[] = [];
  for (const abs of await makeGlob(ROOT)(["trees/**/*.tree"])) {
    if (abs === BASE_MACROS) continue; // the definitions themselves are not handrolls
    const src = readFileSync(abs, "utf-8");
    const hits = findHandrolls(src, index)
      .filter((h) => !notationOnly || h.notation !== null)
      .map((h) => ({ ...h, line: lineOf(lineStarts(src), h.startOffset) }));
    if (hits.length > 0) files.push({ file: path.relative(ROOT, abs), hits });
  }

  if (json) {
    const outAbs = path.join(ROOT, OUT_REL);
    mkdirSync(path.dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, `${JSON.stringify({ version: 1, indexSize: index.size, files }, null, 2)}\n`);
  }

  if (files.length === 0) {
    console.log(`macro-check: no handrolled expansions (${index.size} macros indexed)`);
    return;
  }
  report(files, notationOnly);
  console.log("  fix: use the macro, or excuse it with `% macro-check: allow <expansion>`");
  process.exitCode = 1;
}

void main();
