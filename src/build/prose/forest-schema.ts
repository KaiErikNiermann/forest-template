/**
 * The content rules of this forest's prose markup, for the AST editor.
 *
 * Two sources. forester's own primitives (lib/compiler/Expand.ml: \p, \ul,
 * \em, \subtree, \transclude, …) and the frontmatter fixtures are listed here,
 * classified from a survey of every tree (442 files, `forester query syntax`,
 * on 2026-11-26). Every macro takes its rule from the role at the end of its
 * `%! sig` line in trees/base-macros.tree (the grammar is @forester/core's
 * sig.ts: `%! sig \proof(body: content) : block @inline @block`), so a macro
 * joins the schema by being defined with a role (TASK-1.1). A kind named by
 * neither falls back to an unmovable opaque fixture, so a new macro without a
 * role is safe until it is given one.
 *
 * The rules say what an edit may produce, not what every tree already is: the
 * survey found a few trees outside them (a list inside a paragraph, text
 * straight inside a list), and the editor leaves those as written.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { parseMacroSigs, type Role } from "@forester/core";
import { INSERTABLES, type Insertable } from "./insertions";
import { macroInsertables } from "./macro-args";
import type { KindRule, Schema } from "./schema";

const container = (flow: KindRule["flow"], contains: readonly string[], movable = true): KindRule => ({ flow, movable, contains });
const opaque = (flow: KindRule["flow"], movable: boolean): KindRule => ({ flow, movable, contains: null });

/** Blocks that hold prose, where every other block may go too. */
const MIXED = ["@inline", "@block"] as const;

/** forester's block primitives. */
const PRIMITIVE_BLOCKS: Record<string, KindRule> = {
  "#root": container("none", ["@block"], false),
  // A section: fixtures (\title, \taxon, \meta) and then blocks. Moves whole.
  subtree: container("block", ["@block"]),
  p: container("block", ["@inline"]),
  // Inline content written straight inside #root or a subtree (from-syntax.ts LOOSE_KIND): a paragraph with no
  // command of its own. Top-level bare text does not parse, so only commands and math are typed into it.
  "#loose": container("block", ["@inline"]),
  ul: container("block", ["li"]),
  ol: container("block", ["li"]),
  li: container("none", MIXED),
  blockquote: container("block", MIXED),
};

/** Primitive blocks whose inside is code, LaTeX or a reference: moved whole, never opened. */
const OPAQUE_BLOCKS = [
  "#math-display", "tex", "query",
  // A transclusion is a block of the page it sits on: inserted from the page, moved whole.
  "transclude",
] as const;

/** Inline primitives that hold inline content. Not dragged: inline edits are text edits. */
const INLINE_CONTAINERS = ["em", "strong", "footnote"] as const;

/** Inline atoms: text, math, and primitives with arguments the editor does not open. */
const INLINE_ATOMS = [
  // A bare group in prose: `{…}`, or the `[text](addr)` of a Markdown-style link.
  "#group",
  "#text", "#math-inline", "#hash_ident", "code", "ref", "link",
] as const;

/**
 * Fixtures: frontmatter and configuration stay where they are
 * written. Listed for the record; the fallback rule already treats any
 * unnamed kind this way.
 */
export const FIXTURES = [
  "title", "taxon", "date", "meta", "tag", "author", "author/literal", "contributor", "number", "parent",
  "#import", "#put", "#scope", "#alloc", "#decl_xmlns", "#def", "#let", "#verbatim",
] as const;

const PRIMITIVES: Readonly<Record<string, KindRule>> = {
  ...PRIMITIVE_BLOCKS,
  ...Object.fromEntries(OPAQUE_BLOCKS.map((k) => [k, opaque("block", true)])),
  ...Object.fromEntries(INLINE_CONTAINERS.map((k) => [k, container("inline", ["@inline"], false)])),
  ...Object.fromEntries(INLINE_ATOMS.map((k) => [k, opaque("inline", false)])),
  ...Object.fromEntries(FIXTURES.map((k) => [k, opaque("none", false)])),
};

/** The schema rule a signature's role spells: an item or a fixture does not flow. */
export const ruleOfRole = (role: Role): KindRule => ({
  flow: role.flow === "block" || role.flow === "inline" ? role.flow : "none",
  movable: role.movable,
  contains: role.contains,
  ...(role.excludes === undefined ? {} : { excludes: role.excludes }),
  ...(role.exactly === undefined ? {} : { exactly: role.exactly }),
});

/**
 * The schema of a forest whose macros are `macros` (the source of its base-macros.tree): the primitives'
 * rules, and one per macro whose signature has a role. A macro may not redefine a primitive's rule.
 */
export const forestSchema = (macros: string): Schema => {
  const fromSigs = [...parseMacroSigs(macros).values()].flatMap((sig) => {
    const kind = sig.command.slice(1);
    return sig.role === undefined || kind in PRIMITIVES ? [] : [[kind, ruleOfRole(sig.role)] as const];
  });
  return { kinds: { ...Object.fromEntries(fromSigs), ...PRIMITIVES }, fallback: opaque("none", false) };
};

/** Where a forest keeps the macros its schema is read from. */
export const baseMacrosOf = (root: string): string => path.join(root, "trees", "base-macros.tree");

/** This repository, three folders above this module's (src/build/prose). */
const REPO = path.resolve(__dirname, "..", "..", "..");

/** The schema of this repository's own forest, read once: for tests and offline tools. */
export const FOREST_SCHEMA: Schema = forestSchema(readFileSync(baseMacrosOf(REPO), "utf8"));

/** What a forest's base-macros.tree gives the editor: its schema, and the macros the palette offers with a form. */
export interface ForestMacros {
  readonly schema: Schema;
  readonly catalogue: readonly Insertable[];
}

const macrosFrom = (source: string): ForestMacros => {
  const sigs = parseMacroSigs(source);
  return { schema: forestSchema(source), catalogue: [...INSERTABLES, ...macroInsertables(sigs, INSERTABLES)] };
};

/** This repository's forest's, read once. */
const OWN: ForestMacros = { schema: FOREST_SCHEMA, catalogue: macrosFrom(readFileSync(baseMacrosOf(REPO), "utf8")).catalogue };

const cached = new Map<string, { readonly stamp: string; readonly macros: ForestMacros }>();

/**
 * The schema and insert catalogue of the forest at `root`, read again whenever its base-macros.tree changes (a
 * role edited while the dev server runs). A forest with no base-macros.tree of its own (a test's throwaway
 * one) has this repository's.
 */
export const macrosOf = (root: string): ForestMacros => {
  const file = baseMacrosOf(root);
  if (!existsSync(file)) return OWN;
  const { mtimeMs, size } = statSync(file);
  const stamp = `${mtimeMs}:${size}`;
  const hit = cached.get(root);
  if (hit?.stamp === stamp) return hit.macros;
  const macros = macrosFrom(readFileSync(file, "utf8"));
  cached.set(root, { stamp, macros });
  return macros;
};

export const schemaOf = (root: string): Schema => macrosOf(root).schema;
