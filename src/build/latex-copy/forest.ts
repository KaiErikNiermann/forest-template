/**
 * forest.ts — the forest's macro table and compiled figure documents, read
 * from disk. Everything that builds a LaTeX copy outside a test (the dev
 * server, the batch check) gets them here.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { KATEX_MACROS } from "../../../theme/dev/javascript-source/katex-config";
import { katexMacroTable, macroTable, mergeTables, type MacroTable } from "./macros";

const KATEX_CONFIG = "theme/dev/javascript-source/katex-config.ts";

/**
 * Every `*macros.tree` under `trees/`, `base-macros.tree` last so it wins as
 * in the editor's table, over KaTeX's own macros (which forester never
 * defined, and which a tree macro of the same name replaces).
 */
export const forestMacroTable = (root: string): MacroTable => {
  const dir = path.join(root, "trees");
  const names = readdirSync(dir).filter((name) => name.endsWith("macros.tree"));
  names.sort((a, b) => Number(a === "base-macros.tree") - Number(b === "base-macros.tree"));
  const trees = macroTable(names.map((name) => ({ file: `trees/${name}`, text: readFileSync(path.join(dir, name), "utf8") })));
  return mergeTables(katexMacroTable(KATEX_MACROS, KATEX_CONFIG, readFileSync(path.join(root, KATEX_CONFIG), "utf8")), trees);
};

export const isResourceHash = (hash: string): boolean => /^[0-9a-f]{32}$/.test(hash);

/** The document forester compiled for the figure with this hash, or null when the build has not made it. */
export const compiledFigure = (root: string, hash: string): string | null => {
  const file = path.join(root, "build", "resources", `${hash}.tex`);
  return isResourceHash(hash) && existsSync(file) ? readFileSync(file, "utf8") : null;
};

/** The files /__dev/open may open besides trees: a macro KaTeX defines lives here. */
export const OPENABLE_NON_TREE: readonly string[] = [KATEX_CONFIG];
