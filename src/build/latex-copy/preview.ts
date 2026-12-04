/**
 * preview.ts — a macro as KaTeX draws it, for the macro list beside the LaTeX
 * copy: each argument stands in as a letter, forester's own expansion is done
 * by `expandMacros`, and the result goes through the page's renderer
 * (src/build/render/math.ts), so the preview is what the page would show.
 */

import { renderTex } from "../render/math";
import { expandMacros, type LocatedMacro, type MacroTable } from "./macros";

const PLACEHOLDERS = ["x", "y", "z", "w"] as const;

/** The call a preview draws: `\name{x}{y}`. */
export const sampleCall = (macro: LocatedMacro): string =>
  `\\${macro.name}${Array.from({ length: macro.args }, (_, i) => `{${PLACEHOLDERS[i] ?? "x"}}`).join("")}`;

/** KaTeX's HTML for the macro, or null when its body is not something KaTeX draws. */
export const previewHtml = (macro: LocatedMacro, table: MacroTable): string | null => {
  const [node] = renderTex(expandMacros(sampleCall(macro), table), false);
  const html = (node as { value?: unknown } | undefined)?.value;
  return typeof html === "string" && !html.includes("katex-error") ? html : null;
};
