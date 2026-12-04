/**
 * The symbol arena's snippet list: what gets drawn three ways.
 *
 * Two sources, merged by `buildSnippets`:
 *   - snippets.json, written by hand: the cases someone saw go wrong, each with
 *     a note. Add a line there to put a symbol in the arena.
 *   - the forest itself: the most frequent control sequences in its `\infrule`
 *     cells, each with the shortest real cell that uses it, and the most frequent
 *     whole cells. `extractFromCells` is the pure part (tested).
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { infruleBodies, treeFiles } from "../build/prose/infrule-bodies";
import { parseMathpar, type Item, type Lines, type Rule } from "../build/prose/mathpar";
import seed from "./snippets.json";

export interface Snippet {
  readonly id: string;
  /** One math formula, as it would sit in a rule's premise or conclusion. */
  readonly tex: string;
  readonly note?: string;
  /** Where it came from: written by hand, a frequent symbol, or a frequent whole cell. */
  readonly source: "seed" | "symbol" | "cell";
}

/** A formula in a rule's cells and how often the forest uses it. */
export interface CellCount {
  readonly tex: string;
  readonly count: number;
}

export interface ExtractOptions {
  /** How many control sequences, most frequent first. */
  readonly symbols: number;
  /** How many whole cells, most frequent first. */
  readonly cells: number;
  /** Cells longer than this are not offered as examples. */
  readonly maxLength: number;
}

export const DEFAULT_EXTRACT: ExtractOptions = { symbols: 40, cells: 20, maxLength: 48 };

/** The control words (`\vdash`, not `\,`) in `tex`, in order, repeats included. */
export const controlWords = (tex: string): string[] => [...tex.matchAll(/\\[A-Za-z]+/g)].map((m) => m[0]);

/** Control words by how many cells use them (once per cell), most used first, ties by name. */
export const rankControlWords = (cells: readonly CellCount[]): { word: string; cells: number }[] => {
  const used = new Map<string, number>();
  for (const { tex, count } of cells) {
    for (const word of new Set(controlWords(tex))) used.set(word, (used.get(word) ?? 0) + count);
  }
  return [...used].map(([word, n]) => ({ word, cells: n })).sort((a, b) => b.cells - a.cells || a.word.localeCompare(b.word));
};

const idOf = (prefix: string, tex: string): string => `${prefix}:${tex}`;

/** The snippets the forest's cells suggest: pure, so tests can feed it cells. */
export const extractFromCells = (cells: readonly CellCount[], options: ExtractOptions = DEFAULT_EXTRACT): Snippet[] => {
  const fits = cells.filter((c) => c.tex.length <= options.maxLength);
  const out = new Map<string, Snippet>();
  for (const { word } of rankControlWords(cells).slice(0, options.symbols)) {
    const shortest = fits
      .filter((c) => controlWords(c.tex).includes(word) && c.tex.length > word.length)
      .sort((a, b) => a.tex.length - b.tex.length || b.count - a.count || a.tex.localeCompare(b.tex))[0];
    if (shortest !== undefined && !out.has(shortest.tex)) out.set(shortest.tex, { id: idOf("symbol", word), tex: shortest.tex, note: `shortest cell with ${word}`, source: "symbol" });
  }
  const common = [...fits].sort((a, b) => b.count - a.count || a.tex.localeCompare(b.tex)).slice(0, options.cells);
  for (const { tex, count } of common) {
    if (!out.has(tex)) out.set(tex, { id: idOf("cell", tex), tex, note: `used ${count} times`, source: "cell" });
  }
  return [...out.values()];
};

const cellsOfLines = (lines: Lines): string[] => lines.lines.flatMap((line) => line.items.flatMap(cellsOfItem));
const cellsOfItem = (item: Item): string[] => (item.kind === "math" ? [item.text] : cellsOfRule(item.rule));
const cellsOfRule = (rule: Rule): string[] => [...cellsOfLines(rule.premises), ...cellsOfLines(rule.conclusion)];

/** Every math cell of every parsable `\infrule` in the trees under `treesDir`, counted. */
export const forestCells = (treesDir: string): CellCount[] => {
  const counts = new Map<string, number>();
  for (const file of treeFiles(treesDir)) {
    if (file.endsWith("macros.tree")) continue;
    for (const { body } of infruleBodies(readFileSync(file, "utf8"))) {
      const parsed = parseMathpar(body);
      if (!parsed.ok) continue;
      for (const tex of parsed.value.rules.flatMap(cellsOfRule)) {
        if (tex !== "" && tex !== "□") counts.set(tex, (counts.get(tex) ?? 0) + 1);
      }
    }
  }
  return [...counts].map(([tex, count]) => ({ tex, count }));
};

/** The hand-written snippets (snippets.json). */
export const seedSnippets = (): Snippet[] => seed.map((s) => ({ ...s, source: "seed" as const }));

/** The seed list, then what the forest suggests that the seed does not already hold. */
export const buildSnippets = (root: string, options: ExtractOptions = DEFAULT_EXTRACT): Snippet[] => {
  const seeds = seedSnippets();
  const have = new Set(seeds.map((s) => s.tex));
  const mined = extractFromCells(forestCells(path.join(root, "trees")), options).filter((s) => !have.has(s.tex));
  return [...seeds, ...mined];
};
