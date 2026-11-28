/**
 * The content rules of this forest's prose markup, for the AST editor.
 *
 * Drawn from a survey of every tree (442 files, `forester query syntax`, on
 * 2026-11-26) against the primitives in forester's lib/compiler/Expand.ml and
 * the macros in trees/base-macros.tree. A kind not named here falls back to an
 * unmovable opaque fixture, so a new macro is safe until it is classified.
 *
 * The rules say what an edit may produce, not what every tree already is: the
 * survey found a few trees outside them (a list inside a paragraph, text
 * straight inside a list), and the editor leaves those as written.
 */

import type { KindRule, Schema } from "./schema";

const container = (flow: KindRule["flow"], contains: readonly string[], movable = true): KindRule => ({ flow, movable, contains });
const opaque = (flow: KindRule["flow"], movable: boolean): KindRule => ({ flow, movable, contains: null });

/** Blocks that hold prose, where every other block may go too. */
const MIXED = ["@inline", "@block"] as const;

const blockContainers: Record<string, KindRule> = {
  "#root": container("none", ["@block"], false),
  // A section: fixtures (\title, \taxon, \meta) and then blocks. Moves whole.
  subtree: container("block", ["@block"]),
  p: container("block", ["@inline"]),
  ul: container("block", ["li"]),
  ol: container("block", ["li"]),
  li: container("none", MIXED),
  blockquote: container("block", MIXED),
  // Macros that expand to a \subtree with their own taxon.
  solution: container("block", MIXED),
  proof: container("block", MIXED),
  table: container("block", ["tr"]),
  tr: container("none", ["td", "th"]),
  td: container("none", ["@inline"]),
  th: container("none", ["@inline"]),
};

/** Blocks whose inside is code, LaTeX or a reference: moved whole, never opened. */
const OPAQUE_BLOCKS = [
  "#math-display", "hr", "codeblock", "infrule", "texfig", "ltexfig", "tex", "texmath",
  "align", "algo", "grammar", "d3", "d3p", "d3inline", "verso", "embed", "query",
] as const;

/** Inline markup that holds inline content. Not dragged: inline edits are text edits. */
const INLINE_CONTAINERS = ["em", "strong", "nowrap", "footnote", "mark", "dem"] as const;

/** Inline atoms and inline markup with arguments the editor does not open. */
const INLINE_ATOMS = [
  // A bare group in prose: `{…}`, or the `[text](addr)` of a Markdown-style link.
  "#group",
  "#text", "#math-inline", "#hash_ident", "code", "cite", "cf", "C", "ref", "link", "comment", "symdef", "symref",
] as const;

/**
 * Fixtures: frontmatter, configuration and transclusions stay where they are
 * written. Listed for the record; the fallback rule already treats any
 * unnamed kind this way.
 */
export const FIXTURES = [
  "title", "taxon", "date", "meta", "tag", "author", "author/literal", "contributor", "number", "parent",
  "transclude", "#import", "#put", "#scope", "#alloc", "#decl_xmlns", "#def", "#let", "#verbatim",
] as const;

export const FOREST_SCHEMA: Schema = {
  kinds: {
    ...blockContainers,
    ...Object.fromEntries(OPAQUE_BLOCKS.map((k) => [k, opaque("block", true)])),
    ...Object.fromEntries(INLINE_CONTAINERS.map((k) => [k, container("inline", ["@inline"], false)])),
    ...Object.fromEntries(INLINE_ATOMS.map((k) => [k, opaque("inline", false)])),
    ...Object.fromEntries(FIXTURES.map((k) => [k, opaque("none", false)])),
  },
  fallback: opaque("none", false),
};
