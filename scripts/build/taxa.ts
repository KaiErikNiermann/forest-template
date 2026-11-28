/**
 * The taxa a section may take, for the page's taxon field (TASK-1.16.2): the
 * forest's own `\taxon{…}` uses, most used first, then the defaults no tree
 * uses yet. The same set as vscode-forester's `@taxon` completion source
 * (src/sig-completion.ts, resolveDynamic): its DEFAULT_TAXONS
 * (src/language/command-metadata.ts) plus every taxon in the forest. The
 * extension lives in another repository, so the defaults are copied here;
 * keep the two lists in step.
 */

import { readdir, readFile } from "node:fs/promises";
import * as path from "node:path";

export const DEFAULT_TAXA: readonly string[] = [
  "Definition", "Theorem", "Lemma", "Proposition", "Corollary", "Example",
  "Remark", "Note", "Proof", "Construction", "Conjecture", "Exercise",
  "Problem", "Solution", "Reference", "Person", "Institution",
];

export interface Taxon {
  readonly taxon: string;
  /** How many `\taxon{…}` in the forest name it. */
  readonly uses: number;
}

/** A taxon written as one plain braced argument. */
const TAXON = /\\taxon\s*\{([^{}\n]*)\}/g;

/** Every taxon in `sources` with its count, most used first (ties by name), then the unused defaults. */
export const taxaOf = (sources: Iterable<string>): readonly Taxon[] => {
  const counts = new Map<string, number>();
  for (const text of sources) {
    for (const match of text.matchAll(TAXON)) {
      const taxon = match[1]!.trim();
      if (taxon !== "") counts.set(taxon, (counts.get(taxon) ?? 0) + 1);
    }
  }
  const used = [...counts].map(([taxon, uses]) => ({ taxon, uses })).sort((a, b) => b.uses - a.uses || a.taxon.localeCompare(b.taxon));
  return [...used, ...DEFAULT_TAXA.filter((t) => !counts.has(t)).map((taxon) => ({ taxon, uses: 0 }))];
};

/** The taxa of the forest at `root` (its trees/ directory, recursively). */
export const forestTaxa = async (root: string): Promise<readonly Taxon[]> => {
  const trees = path.join(root, "trees");
  const files = (await readdir(trees, { recursive: true })).filter((f) => f.endsWith(".tree"));
  return taxaOf(await Promise.all(files.map((f) => readFile(path.join(trees, f), "utf8"))));
};
