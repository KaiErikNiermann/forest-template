/**
 * Generate the symbol arena and measure it.
 * Run: `just symbol-arena` (or `tsx scripts/symbol-arena/run.ts [--top N] [--no-measure]`).
 *
 * 1. the snippet list (snippets.ts: hand-written seeds plus what the forest uses),
 * 2. each snippet compiled to SVG the way forester compiles a figure (latex.ts,
 *    cached by content hash) and rendered through KaTeX (katex.ts),
 * 3. data.json for the page at /__dev/symbol-arena/ (a dev-server route),
 * 4. unless --no-measure: the page opened in headless Chromium, each snippet's
 *    three cells photographed, and the differences measured (measure.ts), then
 *    written back into data.json and report.json and printed, worst first.
 */
import { chromium, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import pLimit from "p-limit";
import { forestEditorMacros } from "../build/editor-macros";
import { katexMacros, renderKatex } from "./katex";
import { compileCached, latexCommands, mathparPreamble } from "./latex";
import { compare, decodePng, inkSize } from "./measure";
import { describe, percent, sortedEntries } from "./order";
import { arenaPaths } from "./paths";
import { serveArena } from "./serve";
import { buildSnippets, type Snippet } from "./snippets";
import type { ArenaData, Column, Difference, Entry } from "./types";

/** 13pt (10pt math scaled 1.3 by dvisvgm) in CSS px. */
const FONT_SIZE_PX = (13 * 96) / 72;
/** Device pixels per CSS px of the screenshots: finer ratios than 1x allows. */
const SCALE = 2;
const COLUMNS: readonly Column[] = ["katex", "editor"];

const root = path.resolve(__dirname, "..", "..");
const paths = arenaPaths(root);

const generate = async (snippets: readonly Snippet[]): Promise<Entry[]> => {
  const commands = latexCommands(readFileSync(path.join(root, "forest.toml"), "utf8"));
  const preamble = mathparPreamble(path.join(root, "build", "resources"));
  const forestMacros = forestEditorMacros(path.join(root, "trees"));
  const macros = katexMacros(forestMacros);
  const limit = pLimit(4);
  return Promise.all(snippets.map((snippet) => limit(async (): Promise<Entry> => {
    const latex = await compileCached(snippet.tex, preamble, forestMacros, commands, paths.svgDir);
    const katex = renderKatex(snippet.tex, macros);
    return {
      id: snippet.id,
      tex: snippet.tex,
      note: snippet.note ?? null,
      source: snippet.source,
      hash: latex.hash,
      svg: latex.svg === null ? null : `${latex.hash}.svg`,
      latexError: latex.error,
      katex: katex.html,
      katexError: katex.error,
      latexInk: null,
      differences: {},
    };
  })));
};

const shoot = async (page: Page, row: number, column: "latex" | Column): Promise<ReturnType<typeof decodePng>> =>
  decodePng(await page.locator(".rows > .row").nth(row).locator(`.ink[data-column="${column}"]`).screenshot());

/** Open the arena page in headless Chromium (finished drawing), run `fn` on it, and close everything. */
const withArenaPage = async <T>(fn: (page: Page) => Promise<T>): Promise<T> => {
  const { server, url } = await serveArena(root);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: SCALE, colorScheme: "light" })).newPage();
    page.on("pageerror", (error) => { console.error(`page error: ${error.message}`); });
    await page.goto(url);
    await page.waitForFunction(() => document.documentElement.dataset["ready"] !== undefined && document.documentElement.dataset["ready"] !== "false", undefined, { timeout: 120_000 });
    if (await page.evaluate(() => document.documentElement.dataset["ready"]) === "error") throw new Error("the arena page failed to load; see its message in the page");
    return await fn(page);
  } finally {
    await browser.close();
    server.close();
  }
};

/** Photograph every row's cells and measure the columns against LaTeX. */
const measure = (entries: readonly Entry[]): Promise<Entry[]> => withArenaPage(async (page) => {
  const ids = await page.locator(".rows > .row").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset["id"] ?? ""));
  const byId = new Map(entries.map((e) => [e.id, e]));
  const measured: Entry[] = [];
  for (const [row, id] of ids.entries()) {
    const entry = byId.get(id);
    if (entry === undefined) continue;
    const reference = entry.svg === null ? null : await shoot(page, row, "latex");
    const differences: Partial<Record<Column, Difference>> = {};
    for (const column of COLUMNS) {
      const other = reference === null ? null : await shoot(page, row, column);
      const found = reference === null || other === null ? null : compare(reference, other, SCALE);
      if (found !== null) differences[column] = found;
    }
    measured.push({ ...entry, latexInk: reference === null ? null : inkSize(reference, SCALE), differences });
  }
  return measured;
});

/** The finished page (with the measured differences) as images: the whole page, and its first screen. */
const capture = (): Promise<void> => withArenaPage(async (page) => {
  await page.screenshot({ path: path.join(paths.dir, "page.png"), fullPage: true });
  await page.screenshot({ path: path.join(paths.dir, "page-top.png") });
});

const printTop = (entries: readonly Entry[], top: number): void => {
  console.log(`\nLargest differences from LaTeX (ink boxes centred; diff = share of ink that differs), ${entries.length} snippets:`);
  for (const entry of sortedEntries(entries, "worst").slice(0, top)) {
    const parts = COLUMNS.map((column) => {
      const d = entry.differences[column];
      return d === undefined ? `${column} -` : `${column} ${describe(d)}`;
    });
    console.log(`  ${percent(Math.max(0, ...Object.values(entry.differences).map((d) => d.diff))).padStart(4)}  ${entry.tex}   [${parts.join(" | ")}]`);
  }
  const failed = entries.filter((e) => e.svg === null || e.katex === null);
  for (const entry of failed) console.log(`  failed: ${entry.tex}  (${entry.svg === null ? "LaTeX" : ""}${entry.svg === null && entry.katex === null ? ", " : ""}${entry.katex === null ? "KaTeX" : ""})`);
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const topAt = args.indexOf("--top");
  const top = topAt === -1 ? 15 : Number(args[topAt + 1]);
  mkdirSync(paths.dir, { recursive: true });
  const snippets = buildSnippets(root);
  console.log(`${snippets.length} snippets`);
  let entries = await generate(snippets);
  const write = (list: readonly Entry[]): void => {
    const data: ArenaData = { generatedAt: new Date().toISOString(), fontSizePx: FONT_SIZE_PX, entries: list };
    writeFileSync(paths.data, JSON.stringify(data, null, 1));
  };
  write(entries);
  if (!args.includes("--no-measure")) {
    entries = await measure(entries);
    write(entries);
    await capture();
    writeFileSync(path.join(paths.dir, "report.json"), JSON.stringify(sortedEntries(entries, "worst").map(({ id, tex, latexInk, differences }) => ({ id, tex, latexInk, differences })), null, 1));
    printTop(entries, top);
  }
  console.log(`\nPage: /__dev/symbol-arena/ on the dev server (data: ${path.relative(root, paths.data)})`);
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
