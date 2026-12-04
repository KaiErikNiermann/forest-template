/**
 * latex-copy-check.ts — compile the templated LaTeX copy of every formula and
 * figure the built forest carries a source span for, and report how many
 * compile (TASK-22). `just latex-copy-check`.
 *
 * The items come from the built pages (`output/notes`), so the build should be
 * current; a span that no longer names source text is counted apart. The trees
 * are only read. Documents compile in `.scratch/latex-copy-check/`, each job's
 * directory removed when it ends; the JSON report stays there.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { parse } from "smol-toml";
import { buildCopy } from "./build/latex-copy/copy";
import { collectItems, type Item } from "./build/latex-copy/collect";
import { summarize, type Result } from "./build/latex-copy/check";
import { compileDocument } from "./build/latex-copy/compile";
import { compiledFigure, forestMacroTable } from "./build/latex-copy/forest";
import { parseSourceSpan } from "./build/source-span";

const ROOT = path.resolve(__dirname, "..");

const { values } = parseArgs({
  options: {
    notes: { type: "string", default: path.join(ROOT, "output", "notes") },
    scratch: { type: "string", default: path.join(ROOT, ".scratch", "latex-copy-check") },
    jobs: { type: "string", default: "3" },
    limit: { type: "string", default: "0" },
    only: { type: "string", default: "" },
    json: { type: "string", default: "" },
    "retry-failed": { type: "string", default: "" },
  },
});

const compileCommand = (): readonly string[] => {
  const latex = (parse(readFileSync(path.join(ROOT, "forest.toml"), "utf8")) as { forest?: { latex?: { compile_command?: string[] } } }).forest?.latex;
  return latex?.compile_command ?? ["latex", "-halt-on-error", "-interaction=nonstopmode"];
};

const sourceOf = (span: string): string | null => {
  const parsed = parseSourceSpan(span);
  if (parsed === null) return null;
  const bytes = readFileSync(path.join(ROOT, parsed.file));
  return parsed.end > bytes.length ? null : bytes.subarray(parsed.start, parsed.end).toString("utf8");
};

const table = forestMacroTable(ROOT);
const command = compileCommand();

const check = async (item: Item): Promise<Result> => {
  const source = sourceOf(item.span);
  if (source === null) return { item, status: "unreadable", reason: "span is outside the file (the build is older than the tree)" };
  const compiled = item.hash === undefined ? undefined : compiledFigure(ROOT, item.hash);
  if (item.kind === "figure" && compiled === null) return { item, status: "unreadable", reason: "no build/resources document for the figure" };
  const copy = buildCopy({ kind: item.kind, source, span: item.span, display: item.display, ...(compiled === null || compiled === undefined ? {} : { compiled }), table });
  const outcome = await compileDocument(copy.templated, command, values.scratch);
  return outcome.ok
    ? { item, status: "compiled", passes: outcome.passes }
    : { item, status: "failed", reason: outcome.reason, detail: outcome.detail };
};

const main = async (): Promise<number> => {
  const all = collectItems(values.notes);
  const kind = values.only === "" ? all : all.filter((item) => item.kind === values.only);
  // A report from an earlier run: only what failed in it, to check a fix without compiling everything again.
  const failedBefore = values["retry-failed"] === ""
    ? null
    : new Set((JSON.parse(readFileSync(values["retry-failed"], "utf8")) as { results: Result[] }).results.map((r) => r.item.span));
  const wanted = failedBefore === null ? kind : kind.filter((item) => failedBefore.has(item.span));
  const items = Number(values.limit) > 0 ? wanted.slice(0, Number(values.limit)) : wanted;
  console.log(`${items.length} items (${items.filter((i) => i.kind === "formula").length} formulas, ${items.filter((i) => i.kind === "figure").length} figures) from ${values.notes}`);
  mkdirSync(values.scratch, { recursive: true });
  const results: Result[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < items.length; at = next++) {
      results[at] = await check(items[at]!);
      if ((at + 1) % 100 === 0) console.log(`  ${at + 1}/${items.length}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Number(values.jobs)) }, worker));
  const summary = summarize(results);
  console.log(`\ncompiled ${summary.compiled} of ${summary.compiled + summary.failed} (${summary.rate.toFixed(2)}%); ${summary.unreadable} unreadable`);
  for (const cls of summary.classes) {
    console.log(`\n${String(cls.count).padStart(5)}  ${cls.reason}`);
    for (const ex of cls.examples) console.log(`         ${ex.kind} ${ex.span} (page ${ex.page})`);
  }
  const report = values.json === "" ? path.join(values.scratch, "report.json") : values.json;
  writeFileSync(report, JSON.stringify({ summary, results: results.filter((r) => r.status !== "compiled") }, null, 1));
  console.log(`\nreport: ${path.relative(ROOT, report)}`);
  return summary.failed === 0 ? 0 : 1;
};

main().then((code) => { process.exitCode = code; }, (error: unknown) => { console.error(error); process.exitCode = 2; });
