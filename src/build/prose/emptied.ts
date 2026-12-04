/**
 * Which element an edit left empty and should go (TASK-1.34).
 *
 * An element the user empties out is removed once its editor closes, unless it
 * holds a place in a structure. The rule follows the schema
 * (forest-schema.ts): a block that flows freely (a paragraph, quotation,
 * formula, code block, figure, list) goes when it shows nothing; an item that
 * only sits in its own container (a list item, a table cell, a column) stays,
 * and so does a block that is the only content of a container other than the
 * tree itself (the one paragraph of a list item, column or section), so no
 * container is left hollow. A block whose parent is left empty by its removal
 * takes the parent with it: a quotation holding one emptied paragraph goes
 * whole, and a list whose items are all empty goes whole.
 *
 * "Empty" is what the page shows: no text but white space, empty inline
 * styles, an empty formula or code body, or a figure still as its insert
 * template wrote it (insertions.ts). A table, two columns, a section, a rule
 * or a transclusion is never empty by this rule: each draws something, or
 * holds structure, with nothing typed into it.
 */

import { INSERTABLES } from "./insertions";
import type { ViewNode } from "./view";

/** Prose containers: empty when everything in them is. */
const CONTAINERS: ReadonlySet<string> = new Set([
  "p", "#loose", "blockquote", "sidenote", "ul", "ol", "li", "em", "strong", "nowrap", "mark", "dem",
]);

/** Atoms with a body, by the shape of their source when the body holds nothing. */
const EMPTY_SOURCE: Readonly<Record<string, RegExp>> = {
  "#math-display": /^##\{\s*\}$/,
  "#math-inline": /^#\{\s*\}$/,
  code: /^\\code\{\s*\}$/,
  codeblock: /^\\codeblock\{[^{}]*\}\{\s*\}$/,
  texfig: /^\\texfig\{\s*\\\[\s*\\begin\{tikzcd\}\s*\\end\{tikzcd\}\s*\\\]\s*\}$/,
};

/** Figures whose stub draws something: empty while their source is still their insert template, white space aside. */
const STUBS: ReadonlyMap<string, string> = new Map(
  INSERTABLES.filter((i) => ["infrule", "grammar", "texfig"].includes(i.kind)).map((i) => [i.kind, i.template.replaceAll(/\s/g, "")]),
);

/** Whether `node` shows nothing on the page, by the rule above. */
export const isEmptyNode = (node: ViewNode): boolean => {
  if (node.kind === "#text") return node.excerpt.trim() === "";
  if (CONTAINERS.has(node.kind)) return node.children.every(isEmptyNode);
  if (EMPTY_SOURCE[node.kind]?.test(node.excerpt) === true) return true;
  return STUBS.get(node.kind) === node.excerpt.replaceAll(/\s/g, "");
};

/** A byte range in the file: what an edit wrote (empty when it only deleted). */
export interface Written {
  readonly start: number;
  readonly end: number;
}

/** Whether `node` holds `range`; an empty range must lie strictly inside, not on an edge it shares with a neighbour. */
const holds = (node: ViewNode, range: Written): boolean => range.start === range.end
  ? node.bytes.start < range.start && range.start < node.bytes.end
  : node.bytes.start <= range.start && range.end <= node.bytes.end;

/** The nodes from `root` down to the deepest one that holds `range`. */
const pathTo = (root: ViewNode, range: Written): ViewNode[] => {
  const path = [root];
  for (let at = root.children.find((c) => holds(c, range)); at !== undefined; at = at.children.find((c) => holds(c, range))) path.push(at);
  return path;
};

/** What a container holds besides its fixtures (a section's \title, \taxon). */
const contentOf = (node: ViewNode): ViewNode[] => node.children.filter((c) => c.role !== "fixture");

/**
 * The element to remove after an edit that wrote `range` in the tree `root`: the
 * nearest block around the write, when it shows nothing and holds no place,
 * widened to each parent block that it leaves empty. Null when nothing goes.
 */
export const emptiedBy = (root: ViewNode, range: Written): ViewNode | null => {
  const path = pathTo(root, range);
  let i = path.length - 1;
  while (i > 0 && path[i]!.role !== "block") i -= 1;
  if (i === 0 || !isEmptyNode(path[i]!)) return null;
  while (i > 1 && path[i - 1]!.role === "block" && isEmptyNode(path[i - 1]!)) i -= 1;
  const parent = path[i - 1]!;
  const lone = contentOf(parent).length === 1;
  return parent.role !== "root" && lone ? null : path[i]!;
};
