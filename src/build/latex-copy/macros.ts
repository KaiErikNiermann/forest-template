/**
 * macros.ts — the forest's math macros with where each is defined, and the
 * two questions the LaTeX copy asks of them: which macros does a piece of TeX
 * use (directly, or through another macro's body), and what does a use of one
 * expand to.
 *
 * The table is the dev math editor's (editor-macros.ts: only math macros,
 * bodies as `#1` positional TeX), plus the file and line of each definition,
 * plus the macros KaTeX gets that forester never defined (katex-config.ts).
 * Forester expands macros at compile time, so a figure's raw body and a
 * formula's source still name them and a standalone document has to define them.
 */

import { matchBrace, parseDefs, positionalBody, stripComments, unwrap, type MacroDef } from "@forester/core";
import { editorMacro, type EditorMacro } from "../editor-macros";

/** A macro with its definition's place. `line` is 1-based. */
export interface LocatedMacro extends EditorMacro {
  readonly name: string;
  readonly file: string;
  readonly line: number;
}

export type MacroTable = ReadonlyMap<string, LocatedMacro>;

export interface MacroSource {
  /** Path relative to the forest root, as the dev server's routes name files. */
  readonly file: string;
  readonly text: string;
}

const lineOf = (text: string, offset: number): number => {
  let line = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) line += 1;
  return line;
};

/** Commands only forester gives meaning to: a macro whose body calls one is not LaTeX. */
const FORESTER_COMMANDS: ReadonlySet<string> = new Set([
  "scope", "put", "get", "alloc", "subtree", "transclude", "let", "em", "strong", "code", "pre", "p", "title", "taxon",
  "query", "datalog", "ref", "link", "cite", "startverb", "stopverb",
]);

/** A body that is forester's: an HTML element, a path (`\base/tex-preamble`) or one of its commands. */
const usesForester = (body: string): boolean =>
  body.includes(String.raw`\<html:`) || /\\\w+\/\w/.test(body) || controlWords(body).some((name) => FORESTER_COMMANDS.has(name));

/**
 * A macro a formula can use: the editor's math macros, and the ones whose body
 * is bare TeX (`\def\inv{^{-1}}`, `\def\Lim[x]{\operatorname{lim}_{\x}}`), which the
 * editor's table leaves out because MathLive cannot nest a body that is not a
 * math group. A body that calls forester (HTML, `\scope`, `\em`) is not TeX.
 */
export const latexMacro = (def: MacroDef): EditorMacro | null => {
  const math = editorMacro(def);
  if (math !== null || !/^[A-Za-z]+$/.test(def.name) || usesForester(def.body)) return math;
  let body: string;
  try {
    body = unwrap(def.body);
  } catch {
    return null;
  }
  return { def: positionalBody(def, body), args: def.args.length, expand: false, captureSelection: true };
};

/**
 * The macros the sources define, later sources and later definitions winning,
 * as `editorMacros` orders them. Comments are blanked, not cut, so a line
 * number counts the same lines the file has.
 */
export const macroTable = (sources: readonly MacroSource[]): MacroTable => {
  const table = new Map<string, LocatedMacro>();
  for (const { file, text } of sources) {
    const stripped = stripComments(text);
    for (const def of parseDefs(stripped)) {
      const macro = latexMacro(def);
      if (macro !== null) table.set(def.name, { ...macro, name: def.name, file, line: lineOf(stripped, def.range.start) });
    }
  }
  return table;
};

/**
 * KaTeX's own macros (`"\\cf": "\\texttt{#1}"` in katex-config.ts) as table
 * entries, so a formula using `\cf` gets it defined too. Their line is the
 * one the key is written on.
 */
export const katexMacroTable = (macros: Readonly<Record<string, string>>, file: string, source: string): MacroTable => {
  const table = new Map<string, LocatedMacro>();
  for (const [key, def] of Object.entries(macros)) {
    const name = key.replace(/^\\/, "");
    if (!/^[A-Za-z]+$/.test(name)) continue;
    const args = Math.max(0, ...[...def.matchAll(/#(\d)/g)].map((m) => Number(m[1])));
    const at = source.indexOf(`"${key.replaceAll("\\", "\\\\")}"`);
    table.set(name, { name, def, args, expand: false, captureSelection: true, file, line: at === -1 ? 1 : lineOf(source, at) });
  }
  return table;
};

/** Two tables, the second winning where a name is in both. */
export const mergeTables = (...tables: readonly MacroTable[]): MacroTable => new Map(tables.flatMap((t) => [...t]));

export interface UsedMacro<M extends { readonly def: string } = LocatedMacro> {
  readonly name: string;
  readonly macro: M;
  /** Written in the TeX itself, not only reached through another macro's body. */
  readonly direct: boolean;
}

const CONTROL_WORD = /\\([A-Za-z]+)/g;

/** The names of the control words in `tex`, in order, repeats included. */
export const controlWords = (tex: string): readonly string[] => [...tex.matchAll(CONTROL_WORD)].map(([, name = ""]) => name);

/**
 * The macros `tex` uses: those it names first, in the order it names them,
 * then those their bodies name, each once. Any table of macros with a `def`
 * will do (the symbol arena's holds no file or line).
 */
export const macrosUsed = <M extends { readonly def: string }>(tex: string, table: ReadonlyMap<string, M>): readonly UsedMacro<M>[] => {
  const found = new Map<string, UsedMacro<M>>();
  const queue: string[] = [];
  const visit = (text: string, direct: boolean): void => {
    for (const name of controlWords(text)) {
      const macro = table.get(name);
      if (macro === undefined || found.has(name)) continue;
      found.set(name, { name, macro, direct });
      queue.push(macro.def);
    }
  };
  visit(tex, true);
  for (let body = queue.shift(); body !== undefined; body = queue.shift()) visit(body, false);
  return [...found.values()];
};

/** The text of the `{…}` group starting at `from` (after optional spaces), and the index after it; null when there is none. */
const groupAt = (text: string, from: number): { readonly inner: string; readonly end: number } | null => {
  let open = from;
  while (text[open] === " " || text[open] === "\n") open += 1;
  if (text[open] !== "{") return null;
  const close = matchBrace(text, open);
  return close === null ? null : { inner: text.slice(open + 1, close), end: close + 1 };
};

const MAX_DEPTH = 24;

/**
 * `tex` with every use of a table macro replaced by its body, the arguments
 * put in for `#1`…: what forester's own expansion would have given KaTeX.
 * A use short of its arguments is left as written.
 */
export const expandMacros = (tex: string, table: MacroTable, depth = 0): string => {
  if (depth > MAX_DEPTH) return tex;
  let out = "";
  let at = 0;
  for (const hit of tex.matchAll(CONTROL_WORD)) {
    const index = hit.index;
    if (index < at) continue;
    const macro = table.get(hit[1] ?? "");
    if (macro === undefined) continue;
    const args: string[] = [];
    let end = index + hit[0].length;
    for (let i = 0; i < macro.args; i += 1) {
      const group = groupAt(tex, end);
      if (group === null) break;
      args.push(group.inner);
      end = group.end;
    }
    if (args.length < macro.args) continue;
    const body = macro.def.replace(/#(\d)/g, (_all, n: string) => args[Number(n) - 1] ?? "");
    out += tex.slice(at, index) + `{${expandMacros(body, table, depth + 1)}}`;
    at = end;
  }
  return out + tex.slice(at);
};
