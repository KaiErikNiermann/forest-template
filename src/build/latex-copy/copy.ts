/**
 * copy.ts — what the dev page's LaTeX copy shows for one formula or figure:
 * the source as written, the standalone document, the packages it needs and
 * the macros the source uses. Pure over its inputs, so the dev server's route,
 * the batch check (src/latex-copy-check.ts) and the tests all build a copy
 * the same way.
 */

import { figureDocument, formulaDocument, parseFormula, texLivePackages } from "./template";
import { macrosUsed, type MacroTable, type UsedMacro } from "./macros";

export type CopyKind = "formula" | "figure";

export interface CopyInput {
  readonly kind: CopyKind;
  /** The span's bytes as written. */
  readonly source: string;
  /** The span, `trees/0008.tree:213-256`. */
  readonly span: string;
  /** Display math (a formula's `data-display`); ignored for a figure. */
  readonly display: boolean;
  /** The document forester compiled for a figure (`build/resources/<hash>.tex`). */
  readonly compiled?: string;
  readonly table: MacroTable;
}

export interface CopyData {
  readonly kind: CopyKind;
  readonly direct: string;
  readonly templated: string;
  readonly packages: readonly string[];
  readonly macros: readonly UsedMacro[];
}

export const buildCopy = (input: CopyInput): CopyData => {
  if (input.kind === "figure") {
    if (input.compiled === undefined) throw new Error("a figure needs the document forester compiled for it");
    const templated = figureDocument(input.compiled, input.span);
    return { kind: "figure", direct: input.source, templated, packages: texLivePackages(input.compiled), macros: macrosUsed(input.source, input.table) };
  }
  const formula = parseFormula(input.source, input.display);
  const macros = macrosUsed(formula.tex, input.table);
  const templated = formulaDocument(formula, macros, input.span);
  return { kind: "formula", direct: input.source, templated, packages: texLivePackages(templated), macros };
};
