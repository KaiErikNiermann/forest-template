/**
 * The calls whose drawing LaTeX makes (`\texfig`, `\ltexfig`, `\align`,
 * `\texmath`, `\infrule`, `\algo`), read as source text, and the lines that
 * matter in the log of a compile that failed.
 *
 * Pure and environment-neutral, like ./prose/text-edit.ts: the dev server's
 * preview (./tex-preview.ts), the page's editor (src/dev/source-edit/
 * texfig.ts) and the unit tests share it.
 */

import { matchBrace } from "@forester/core";

/** The macros of base-macros.tree that hand a raw body to LaTeX (`\tex`). */
export const TEX_MACROS = ["texfig", "ltexfig", "align", "texmath", "infrule", "algo"] as const;
export type TexMacro = (typeof TEX_MACROS)[number];

// eslint-disable-next-line security/detect-non-literal-regexp -- built from the constant macro list above
const HEAD = new RegExp(String.raw`^\\(${TEX_MACROS.join("|")})(?![\w/-])\s*`);

/**
 * The macro of `text` when it is exactly one call of the kinds above:
 * `\name{url}` for `\ltexfig`, then an optional `!` (a raw group) and a braced
 * body that closes where the text ends. `null` for anything else, so an edit
 * that leaves a stray `}` (which would end the call early) is not written.
 */
export const parseTexCall = (text: string): TexMacro | null => {
  const head = HEAD.exec(text);
  if (head === null) return null;
  const macro = head[1] as TexMacro;
  let at = head[0].length;
  if (macro === "ltexfig") {
    if (text[at] !== "{") return null;
    const urlClose = matchBrace(text, at);
    if (urlClose === null) return null;
    at = urlClose + 1;
    while (/\s/.test(text[at] ?? "")) at += 1;
  }
  if (text[at] === "!") at += 1;
  if (text[at] !== "{") return null;
  return matchBrace(text, at) === text.length - 1 ? macro : null;
};

const MESSAGE_CONTEXT_LINES = 3;

/**
 * The part of forester's report of a failed LaTeX run that says what went
 * wrong: from the first `! …` line of TeX's log to its `l.<n>` context line and
 * the one after. The report quotes the whole log (hundreds of lines of loaded
 * packages), which the editor keeps behind "Details".
 */
export const texErrorSummary = (report: string): string => {
  const lines = report.split("\n").map((l) => l.replace(/^\t/, ""));
  const first = lines.findIndex((l) => l.startsWith("! "));
  if (first === -1) {
    const fatal = lines.findIndex((l) => l.includes("fatal LaTeX error") || l.includes("error["));
    return (fatal === -1 ? lines : lines.slice(fatal)).filter((l) => l.trim() !== "").slice(0, MESSAGE_CONTEXT_LINES).join("\n").trim();
  }
  const context = lines.findIndex((l, i) => i > first && /^l\.\d+/.test(l));
  const end = context === -1 ? first + MESSAGE_CONTEXT_LINES : context + 2;
  // `l.<n>` counts lines of the file LaTeX was given, not of the tree, so only the text after it is kept.
  return lines.slice(first, end).map((l) => l.replace(/^l\.\d+\s*/, "near: ")).join("\n").trimEnd();
};
