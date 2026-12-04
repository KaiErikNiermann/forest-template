/**
 * The taxa a section may take, for the page's taxon field (TASK-1.16.2): the
 * forest's own `\taxon{…}` uses, most used first, then the defaults no tree uses
 * yet. Reading and ranking them is @forester/core's (`taxaIn`, `rankTaxa`), so the
 * page offers the same list in the same order as the VS Code extension; this module
 * only reads the forest's files.
 */

import { rankTaxa, taxaIn, type Taxon } from "@forester/core";
import { readdir, readFile } from "node:fs/promises";
import * as path from "node:path";

export type { Taxon } from "@forester/core";

/** The taxa of the forest at `root` (its trees/ directory, recursively). */
export const forestTaxa = async (root: string): Promise<readonly Taxon[]> => {
  const trees = path.join(root, "trees");
  const files = (await readdir(trees, { recursive: true })).filter((f) => f.endsWith(".tree"));
  const sources = await Promise.all(files.map((f) => readFile(path.join(trees, f), "utf8")));
  return rankTaxa(sources.flatMap(taxaIn));
};
