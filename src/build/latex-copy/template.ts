/**
 * template.ts — the LaTeX copy's two forms of a formula or figure.
 *
 * Direct copy is the span's bytes, as the author wrote them (the dev server's
 * /__dev/source). Templated copy is a document that compiles on its own:
 *
 *   - a formula goes into an `article` with the packages KaTeX's vocabulary
 *     needs and one `\providecommand` per forest macro it uses, directly or
 *     through another macro (macros.ts); the macros stay macros, so the
 *     document reads like the source;
 *   - a figure is the document forester compiled for it (`build/resources/
 *     <hash>.tex`, preamble variant, shims and operator macros included).
 *
 * Both start with a comment naming the TeX Live packages the document loads.
 */

import { matchBrace } from "@forester/core";
import { controlWords, type UsedMacro } from "./macros";

export interface Formula {
  /** The TeX between the delimiters, or the whole span when a macro call produced the formula. */
  readonly tex: string;
  readonly display: boolean;
  /** The span was a literal `#{…}` / `##{…}` (else a macro call, left as written). */
  readonly literal: boolean;
}

/** `\startverb` and `\stopverb` tell forester to read what is between them as it is; to TeX they mean nothing. */
const withoutVerbatimMarkers = (tex: string): string => tex.replaceAll(/\\(?:startverb|stopverb)\b/g, "");

/** A formula span's TeX: its literal `#{…}` / `##{…}` peeled, else the call as written. `display` says which a call was. */
export const parseFormula = (span: string, display: boolean): Formula => {
  const open = /^(##?)\{/.exec(span);
  if (open !== null) {
    const brace = open[1]!.length;
    if (matchBrace(span, brace) === span.length - 1) {
      return { tex: withoutVerbatimMarkers(span.slice(brace + 1, -1)).trim(), display: open[1] === "##", literal: true };
    }
  }
  return { tex: span.trim(), display, literal: false };
};

/** The TeX Live package that supplies each LaTeX package this forest loads, where it is not the package's own name. */
const TEX_LIVE_PACKAGE: Readonly<Record<string, string>> = {
  amssymb: "amsfonts",
  amsthm: "amscls",
  tikz: "pgf",
  pgfplots: "pgfplots",
  fontenc: "latex",
  inputenc: "latex",
  algpseudocode: "algorithmicx",
  mathrsfs: "jknapltx",
  bm: "tools",
  array: "tools",
  calc: "tools",
  longtable: "tools",
  xspace: "tools",
  color: "graphics",
  graphicx: "graphics",
  keyval: "graphics",
  xkeyval: "xkeyval",
  expl3: "l3kernel",
  xparse: "l3packages",
};

/** TikZ libraries that are packages of their own (the rest ship in `pgf`). */
const TIKZ_LIBRARY_PACKAGE: Readonly<Record<string, string>> = {
  spath3: "spath3",
  tikzmark: "tikzmark",
  calligraphy: "tikz-calligraphy",
  "cd": "tikz-cd",
};

/** A control word that needs a package the base set does not load. */
const COMMAND_PACKAGE: Readonly<Record<string, string>> = {
  mathscr: "mathrsfs",
  bm: "bm",
  cancel: "cancel",
  xcancel: "cancel",
  mathbbm: "bbm",
  centernot: "centernot",
  mathpzc: "mathpazo",
  mathbfsf: "mathalpha",
};

const BASE_PACKAGES = ["amsmath", "amssymb", "amsthm", "mathtools", "stmaryrd"] as const;

/** `\usepackage[opts]{a,b}` and `\RequirePackage`, minus comments: the LaTeX package names a document loads. */
export const loadedPackages = (tex: string): readonly string[] => {
  const code = tex.split("\n").map((line) => line.replace(/(?<!\\)%.*$/, "")).join("\n");
  const names = [...code.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)]
    .flatMap((m) => (m[1] ?? "").split(","))
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const libraries = [...code.matchAll(/\\usetikzlibrary\s*\{([^}]*)\}/g)]
    .flatMap((m) => (m[1] ?? "").split(","))
    .map((name) => name.trim());
  return [...new Set([...names, ...libraries.flatMap((l) => (l in TIKZ_LIBRARY_PACKAGE ? [`@library:${l}`] : []))])];
};

/** The TeX Live packages a document needs, sorted: what its `\usepackage` lines and special TikZ libraries name. */
export const texLivePackages = (tex: string): readonly string[] => {
  const out = new Set<string>();
  for (const name of loadedPackages(tex)) {
    if (name.startsWith("@library:")) out.add(TIKZ_LIBRARY_PACKAGE[name.slice("@library:".length)] ?? "pgf");
    else out.add(TEX_LIVE_PACKAGE[name] ?? name);
  }
  if (/\\documentclass[^{]*\{standalone\}/.test(tex)) out.add("standalone");
  return [...out].sort();
};

/** The comment that opens a templated copy. */
export const header = (what: string, source: string, tex: string): string => [
  `% ${what} from the notes forest, as a standalone document.`,
  `% Source: ${source}`,
  `% TeX Live packages needed: ${texLivePackages(tex).join(", ")}`,
  "% Compile with: latex file.tex",
  "",
].join("\n");

/**
 * The macro's definition, whatever LaTeX already calls the name: `\providecommand`
 * makes sure it exists and `\renewcommand` sets it, so `\Im` is the forest's
 * image operator and `\neq` its own symbol, as the page draws them. A body's
 * trailing control space (`\ `), which parsing trims, is put back.
 */
const definitionOf = ({ macro }: UsedMacro): string => {
  const trailingBackslashes = /\\*$/.exec(macro.def)?.[0].length ?? 0;
  const body = trailingBackslashes % 2 === 1 ? `${macro.def} ` : macro.def;
  const arity = macro.args > 0 ? `[${macro.args}]` : "";
  return `\\providecommand{\\${macro.name}}{}\\renewcommand{\\${macro.name}}${arity}{${body}}`;
};

/** Characters KaTeX draws that LaTeX has no math meaning for, and the declaration that gives them one. */
const UNICODE_MATH: Readonly<Record<string, string>> = {
  "ℕ": String.raw`\mathbb{N}`, "ℤ": String.raw`\mathbb{Z}`, "ℚ": String.raw`\mathbb{Q}`, "ℝ": String.raw`\mathbb{R}`, "ℂ": String.raw`\mathbb{C}`,
  "✓": String.raw`\checkmark`,
};

const unicodeDeclarations = (text: string): readonly string[] =>
  [...new Set(text)].flatMap((char) => (char in UNICODE_MATH
    ? [String.raw`\DeclareUnicodeCharacter{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}}{\ensuremath{${UNICODE_MATH[char]}}}`]
    : []));

/** Names KaTeX accepts as aliases that LaTeX does not have, and what they stand for. */
const KATEX_ALIASES: Readonly<Record<string, string>> = { exist: String.raw`\exists` };

const aliasDefinitions = (tex: string): readonly string[] =>
  Object.entries(KATEX_ALIASES)
    .filter(([name]) => controlWords(tex).includes(name))
    .map(([name, meaning]) => `\\providecommand{\\${name}}{${meaning}}`);

/** Environments LaTeX sets as display math themselves: inside `\[ … \]` they are an error. */
const DISPLAY_ENVIRONMENTS = /^\\begin\{(align|alignat|flalign|gather|multline|equation|eqnarray|displaymath)\*?\}[\s\S]*\\end\{\1\*?\}$/;

/** The packages a formula needs beyond the base set, from the control words of its TeX and of the macros it uses. */
const extraPackages = (text: string): readonly string[] => [
  ...new Set(controlWords(text).flatMap((name) => COMMAND_PACKAGE[name] ?? [])),
].sort();

const typeset = (formula: Formula): string => {
  if (!formula.display) return `$${formula.tex}$`;
  return DISPLAY_ENVIRONMENTS.test(formula.tex) ? formula.tex : `\\[\n${formula.tex}\n\\]`;
};

/**
 * A formula as a document that compiles with `latex`. `source` is the span's
 * place (`trees/0008.tree:213-256`), named in the opening comment.
 */
export const formulaDocument = (formula: Formula, used: readonly UsedMacro[], source: string): string => {
  const everything = [formula.tex, ...used.map(({ macro }) => macro.def)].join("\n");
  const packages = [...BASE_PACKAGES, ...extraPackages(everything)];
  const body = [
    String.raw`\documentclass{article}`,
    ...packages.map((name) => String.raw`\usepackage{${name}}`),
    // KaTeX's `\htmlData{notation=…}{…}` marks a documented symbol; LaTeX keeps the symbol.
    ...(everything.includes(String.raw`\htmlData`) ? [String.raw`\providecommand{\htmlData}[2]{#2}`] : []),
    ...unicodeDeclarations(everything),
    ...aliasDefinitions(everything),
    ...(used.length === 0 ? [] : ["", "% Macros of the forest this formula uses:", ...used.map(definitionOf)]),
    "",
    String.raw`\begin{document}`,
    typeset(formula),
    String.raw`\end{document}`,
    "",
  ].join("\n");
  return header("A formula", source, body) + body;
};

/** A figure's compiled document with the comment naming its packages in front. */
export const figureDocument = (compiled: string, source: string): string => header("A figure", source, compiled) + compiled;
