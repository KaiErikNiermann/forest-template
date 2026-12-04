/**
 * Prose elements the page inserts by prefix (TASK-1.4): typing `\ul` while
 * editing a paragraph offers a list, and so on. One catalogue, used by the dev
 * server to decide where each element may go (through the AST editor, so the
 * forest schema is the only judge) and by the page to name the choices.
 *
 * An element goes after the block being edited, or after the nearest of its
 * ancestors where the schema allows it: `\li` in a paragraph inside a list
 * item lands after that item, `\p` in a list item after the list. The page's
 * block palette (TASK-1.16) also places before a block, by the same walk
 * outwards, and inside one, at the end of its content (only there: an empty
 * list or section takes its first element this way).
 */

import type { Param } from "@forester/core";
import { findNode, parentOf, type AstNode } from "./ast";
import { insert, type EditResult } from "./editor";
import { ADDRESS, argProblems, macroCall } from "./macro-args";
import type { Schema } from "./schema";

export interface Insertable {
  /** The command as typed after the backslash. */
  readonly name: string;
  /** The node kind it parses to. */
  readonly kind: string;
  readonly label: string;
  /** The source written, at the indentation of its new line (continuation lines are re-indented). */
  readonly template: string;
  /**
   * The child path, from the new node, of the element to open for typing
   * once the page has rebuilt: [] the node itself, [0] its first child, null none.
   */
  readonly focus: readonly number[] | null;
  /**
   * What fills the template's braces before it is written: a tree's address (\\transclude), or with
   * "args" one argument per parameter of `params`, from the form a macro's signature gives (macro-args.ts).
   */
  readonly takes?: "address" | "args";
  readonly params?: readonly Param[];
}

export const INSERTABLES: readonly Insertable[] = [
  { name: "p", kind: "p", label: "Paragraph", template: String.raw`\p{}`, focus: [] },
  { name: "li", kind: "li", label: "List item", template: String.raw`\li{}`, focus: [] },
  { name: "ul", kind: "ul", label: "Bulleted list", template: "\\ul{\n  \\li{}\n}", focus: [0] },
  { name: "ol", kind: "ol", label: "Numbered list", template: "\\ol{\n  \\li{}\n}", focus: [0] },
  { name: "blockquote", kind: "blockquote", label: "Quotation", template: "\\blockquote{\n  \\p{}\n}", focus: [0] },
  { name: "hr", kind: "hr", label: "Rule", template: String.raw`\hr`, focus: null },
  // Blocks with an editor of their own on the page, opened there once the page has rebuilt.
  { name: "math", kind: "#math-display", label: "Display formula", template: "##{}", focus: [] },
  { name: "infrule", kind: "infrule", label: "Inference rules", template: "\\infrule{\n  \\inferrule{ }{ }\n}", focus: [] },
  { name: "grammar", kind: "grammar", label: "Grammar", template: "\\grammar{\n  {} ::= {}\n}", focus: [] },
  { name: "quiver", kind: "texfig", label: "Commutative diagram", template: "\\texfig{\n  \\[\\begin{tikzcd}\n    A\n  \\end{tikzcd}\\]\n}", focus: [] },
  // The first column's paragraph opens for typing; a ratio other than 1:1 is written by hand (\cols-ratio).
  { name: "cols", kind: "cols", label: "Two columns", template: "\\cols{\n  \\col{\n    \\p{}\n  }\n  \\col{\n    \\p{}\n  }\n}", focus: [0, 0] },
  { name: "table", kind: "table", label: "Table", template: "\\table{\n  \\tr{\\td{} \\td{}}\n}", focus: [0, 0] },
  { name: "subtree", kind: "subtree", label: "Section", template: "\\subtree{\n  \\title{}\n  \\p{}\n}", focus: [] },
  { name: "codeblock", kind: "codeblock", label: "Code block", template: String.raw`\codeblock{text}{}`, focus: [] },
  // Offered with a tree to name (text.ts lists them); the address fills the braces.
  { name: "transclude", kind: "transclude", label: "Transclude a tree", template: String.raw`\transclude{}`, focus: null, takes: "address" },
];

export const insertableNamed = (name: string, catalogue: readonly Insertable[] = INSERTABLES): Insertable | undefined => catalogue.find((i) => i.name === name);

/** Where an element goes from the block it is asked from: before it, after it, or inside it at the end. */
export type Side = "before" | "after" | "inside";
export const SIDES: readonly Side[] = ["before", "after", "inside"];
export const isSide = (value: unknown): value is Side => value === "before" || value === "after" || value === "inside";

/** Where an element may go: child `index` of `targetId`, beside (or inside) a node of kind `after`. */
export interface Insertion {
  readonly name: string;
  readonly label: string;
  readonly targetId: string;
  readonly index: number;
  /** The kind of the node it goes beside (or inside), for saying where. */
  readonly after: string;
  readonly side: Side;
  /** Set when the element needs an argument chosen first (a tree, for \\transclude), or a macro's arguments filled in. */
  readonly takes?: "address" | "args";
  /** The macro's parameters, when it takes "args". */
  readonly params?: readonly Param[];
}

type Found = Insertion & { readonly result: EditResult };

/** The nearest place, from node `id` outwards, where the schema lets `item` go on `side` of it; null if none. */
const nearest = (schema: Schema, root: AstNode, source: string, id: string, item: Insertable, side: Side): Found | null => {
  const at = (targetId: string, index: number, after: string): Found | null => {
    const result = insert(schema, root, source, targetId, index, item.kind, item.template);
    return result.ok ? { name: item.name, label: item.label, targetId, index, after, side, result } : null;
  };
  if (side === "inside") {
    const node = findNode(root, id);
    return node === null || node.body === null ? null : at(node.id, node.children.length, node.kind);
  }
  for (let node = findNode(root, id), parent = parentOf(root, id); node !== null && parent !== null; node = parent, parent = parentOf(root, parent.id)) {
    const found = at(parent.id, parent.children.indexOf(node) + (side === "after" ? 1 : 0), node.kind);
    if (found !== null) return found;
  }
  return null;
};

/** Every element of `catalogue` that may be inserted from node `id`, on each of `sides`, each at its nearest place. */
export const insertionsAt = (schema: Schema, root: AstNode, source: string, id: string, sides: readonly Side[] = ["after"], catalogue: readonly Insertable[] = INSERTABLES): readonly Insertion[] =>
  sides.flatMap((side) => catalogue.flatMap((item) => {
    const found = nearest(schema, root, source, id, item, side);
    if (found === null) return [];
    const { name, label, targetId, index, after } = found;
    return [{
      name, label, targetId, index, after, side,
      ...(item.takes === undefined ? {} : { takes: item.takes }),
      ...(item.params === undefined ? {} : { params: item.params }),
    }];
  }));

export interface PlannedInsertion {
  readonly result: EditResult;
  /** The id, in the file after the write, of the element to open for typing. */
  readonly focus: string | null;
}

/** What to insert for `named` with `arg` (an address) or `args` (a macro's arguments), or why they do not fit it. */
const filled = (named: Insertable, arg: string | undefined, args: readonly string[] | undefined): { readonly item: Insertable } | { readonly reason: string } => {
  const { name } = named;
  if (named.takes === "address") return arg !== undefined && ADDRESS.test(arg) ? { item: { ...named, template: named.template.replace("{}", `{${arg}}`) } } : { reason: `\\${name} needs a tree address` };
  if (arg !== undefined) return { reason: `\\${name} takes no address` };
  if (named.takes !== "args") return args === undefined ? { item: named } : { reason: `\\${name} takes no arguments` };
  if (args === undefined) return { reason: `\\${name} needs its arguments` };
  const params = named.params ?? [];
  const problems = argProblems(params, args);
  return problems.length > 0 ? { reason: `\\${name}: ${problems.join("; ")}` } : { item: { ...named, template: macroCall(name, params, args) } };
};

/** Insert `name` from node `id` at its nearest place on `side`, as insertionsAt offered it from `catalogue`. */
export const planInsertion = (
  schema: Schema, root: AstNode, source: string, id: string, name: string, side: Side = "after", arg?: string,
  args?: readonly string[], catalogue: readonly Insertable[] = INSERTABLES,
): PlannedInsertion => {
  const named = insertableNamed(name, catalogue);
  if (named === undefined) return { result: { ok: false, reason: `\\${name} is not an element the editor inserts` }, focus: null };
  const fill = filled(named, arg, args);
  if ("reason" in fill) return { result: { ok: false, reason: fill.reason }, focus: null };
  const { item } = fill;
  const found = nearest(schema, root, source, id, item, side);
  if (found === null) return { result: { ok: false, reason: `\\${name} may not go here` }, focus: null };
  // Ids are child paths, and an insertion only shifts the siblings after it.
  const focus = item.focus === null ? null : [`${found.targetId}.${found.index}`, ...item.focus].join(".");
  return { result: found.result, focus };
};
