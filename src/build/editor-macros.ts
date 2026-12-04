/**
 * editor-macros.ts — the forest's math macros as a MathLive macro table, for the
 * dev math editor (src/dev/source-edit.ts).
 *
 * Forester expands `\R`, `\baire`, `\prn{x}` at compile time, so the rendered
 * page never names them, but the source the editor loads does. Without a table
 * MathLive shows each one as an unknown command. With it they render as what
 * they stand for and, being `expand: false`, serialise back as the same call, so
 * an edit elsewhere in the formula leaves them as the author wrote them.
 *
 * Only math macros qualify: a body that is a `#{…}` group or a `\notation{…}`.
 * The names must be TeX control words (letters only); MathLive cannot name
 * `\big-symbol`, and a macro that calls one still renders, with that part shown
 * as unknown.
 */

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { parseDefs, positionalBody, stripComments, unwrap, type MacroDef } from "@forester/core";

/** One entry of MathLive's `MathfieldElement.macros`. */
export interface EditorMacro {
  readonly def: string;
  readonly args: number;
  /** Serialise as the macro call rather than its expansion. */
  readonly expand: false;
  /** Select and delete the whole macro as one unit. */
  readonly captureSelection: true;
}

const isMathBody = (body: string): boolean => {
  const trimmed = body.trim();
  return trimmed.startsWith("#{") || trimmed.startsWith(String.raw`\notation{`);
};

export const editorMacro = (def: MacroDef): EditorMacro | null => {
  if (!/^[A-Za-z]+$/.test(def.name) || !isMathBody(def.body)) return null;
  let body: string;
  try {
    body = unwrap(def.body);
  } catch {
    return null; // an unbalanced body: leave the name unknown to the editor
  }
  return { def: positionalBody(def, body), args: def.args.length, expand: false, captureSelection: true };
};

/**
 * `\notation{addr}{body}` itself. Its own forester definition wraps the body in
 * math, which MathLive cannot nest, so it gets the KaTeX form it expands to.
 */
const NOTATION: EditorMacro = {
  def: String.raw`\htmlData{notation=#1}{#2}`,
  args: 2,
  expand: false,
  captureSelection: true,
};

/** The MathLive table for the macro sources given, later definitions winning. */
export const editorMacros = (sources: readonly string[]): Readonly<Record<string, EditorMacro>> => {
  const table: Record<string, EditorMacro> = { notation: NOTATION };
  for (const src of sources) {
    for (const def of parseDefs(stripComments(src))) {
      const macro = editorMacro(def);
      if (macro !== null && def.name !== "notation") table[def.name] = macro;
    }
  }
  return table;
};

/**
 * `editorMacros` over every `*macros.tree` in `treesDir`, `base-macros.tree`
 * last so it wins: what the dev server sends at /__dev/math-macros.json.
 */
export const forestEditorMacros = (treesDir: string): Readonly<Record<string, EditorMacro>> => {
  const files = readdirSync(treesDir).filter((name) => name.endsWith("macros.tree"));
  files.sort((a, b) => Number(a === "base-macros.tree") - Number(b === "base-macros.tree"));
  return editorMacros(files.map((name) => readFileSync(path.join(treesDir, name), "utf8")));
};
