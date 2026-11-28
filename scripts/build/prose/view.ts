/**
 * The AST view's payload: the editor's tree for one file, with each node's
 * schema role and rule spelled out and its range in bytes (what the page's
 * `data-src` spans use), so the browser needs no schema or source of its own.
 * Built on the dev server (`/__dev/ast.json`), drawn by scripts/dev/ast-view/.
 */

import type { AstNode, Range } from "./ast";
import { byteOffsets } from "./from-syntax";
import { ruleOf, type Schema } from "./schema";

/**
 * What a node is to the editor: content that flows as a block or inline, an
 * item that only sits in its own container (a list item, a table row or
 * cell), or a fixture that stays where it is written.
 */
export type Role = "root" | "block" | "inline" | "item" | "fixture";

export interface ViewNode {
  readonly id: string;
  readonly kind: string;
  readonly role: Role;
  readonly movable: boolean;
  /** What it may contain (kind names or @block/@inline/@any); null when the editor never opens it. */
  readonly contains: readonly string[] | null;
  /** UTF-8 byte range in the file, as in `data-src="file:start-end"`. */
  readonly bytes: Range;
  /** The node's source, cut short, for a label and the inspector. */
  readonly excerpt: string;
  readonly children: readonly ViewNode[];
}

export interface ViewFile {
  /** The tree file, relative to the forest root (`trees/0001.tree`). */
  readonly file: string;
  /** The SHA-256 of the file's bytes this view was built from; an edit names it, so a stale view cannot write. */
  readonly digest: string;
  readonly root: ViewNode;
}

const EXCERPT_LENGTH = 240;

export const roleOf = (schema: Schema, kind: string, isRoot: boolean): Role => {
  if (isRoot) return "root";
  const rule = ruleOf(schema, kind);
  if (rule.flow === "block" || rule.flow === "inline") return rule.flow;
  return rule.movable ? "item" : "fixture";
};

/** The view of `root`, whose ranges index `source` (whose bytes hash to `digest`). */
export const toView = (schema: Schema, root: AstNode, source: string, file: string, digest: string): ViewFile => {
  const toBytes = byteOffsets(source);
  const convert = (node: AstNode): ViewNode => {
    const rule = ruleOf(schema, node.kind);
    const isRoot = node.id === root.id;
    const text = source.slice(node.range.start, node.range.end);
    return {
      id: node.id,
      kind: node.kind,
      role: roleOf(schema, node.kind, isRoot),
      movable: !isRoot && rule.movable,
      contains: isRoot ? (rule.contains ?? []) : rule.contains,
      bytes: { start: toBytes(node.range.start), end: toBytes(node.range.end) },
      excerpt: text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH)}…` : text,
      children: node.children.map(convert),
    };
  };
  return { file, digest, root: convert(root) };
};
