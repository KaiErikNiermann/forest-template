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

import { findNode, parentOf, type AstNode } from "./ast";
import { insert, type EditResult } from "./editor";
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
  { name: "table", kind: "table", label: "Table", template: "\\table{\n  \\tr{\\td{} \\td{}}\n}", focus: [0, 0] },
  { name: "subtree", kind: "subtree", label: "Section", template: "\\subtree{\n  \\title{}\n  \\p{}\n}", focus: [] },
  { name: "codeblock", kind: "codeblock", label: "Code block", template: String.raw`\codeblock{text}{}`, focus: null },
];

export const insertableNamed = (name: string): Insertable | undefined => INSERTABLES.find((i) => i.name === name);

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

/** Every catalogue element that may be inserted from node `id`, on each of `sides`, each at its nearest place. */
export const insertionsAt = (schema: Schema, root: AstNode, source: string, id: string, sides: readonly Side[] = ["after"]): readonly Insertion[] =>
  sides.flatMap((side) => INSERTABLES.flatMap((item) => {
    const found = nearest(schema, root, source, id, item, side);
    if (found === null) return [];
    const { name, label, targetId, index, after } = found;
    return [{ name, label, targetId, index, after, side }];
  }));

export interface PlannedInsertion {
  readonly result: EditResult;
  /** The id, in the file after the write, of the element to open for typing. */
  readonly focus: string | null;
}

/** Insert `name` from node `id` at its nearest place on `side`, as insertionsAt offered it. */
export const planInsertion = (schema: Schema, root: AstNode, source: string, id: string, name: string, side: Side = "after"): PlannedInsertion => {
  const item = insertableNamed(name);
  if (item === undefined) return { result: { ok: false, reason: `\\${name} is not an element the editor inserts` }, focus: null };
  const found = nearest(schema, root, source, id, item, side);
  if (found === null) return { result: { ok: false, reason: `\\${name} may not go here` }, focus: null };
  // Ids are child paths, and an insertion only shifts the siblings after it.
  const focus = item.focus === null ? null : [`${found.targetId}.${found.index}`, ...item.focus].join(".");
  return { result: found.result, focus };
};
