/**
 * Content rules as data: for each node kind, how it flows (block, inline),
 * whether it may be moved, and what it may contain. The editor (./editor.ts)
 * consults nothing else, so the same editor and its fuzz tests serve any
 * schema; the forest's own is built in ./forest-schema.ts.
 */

import { walk, type AstNode } from "./ast";

export type Flow = "block" | "inline" | "none";

export interface KindRule {
  readonly flow: Flow;
  /** False for fixtures (title, metadata, imports): they stay where they are written. */
  readonly movable: boolean;
  /**
   * What its children may be: kind names, or "@block", "@inline", "@any". Null
   * for a leaf or an opaque node, whose inside the editor never touches.
   */
  readonly contains: readonly string[] | null;
}

export interface Schema {
  readonly kinds: Readonly<Record<string, KindRule>>;
  /** The rule for a kind the schema does not name: an unmovable opaque fixture. */
  readonly fallback: KindRule;
}

export const ruleOf = (schema: Schema, kind: string): KindRule => schema.kinds[kind] ?? schema.fallback;

/**
 * Whether a node of `child` kind may sit directly inside one of `parent` kind.
 *
 * A container names what it holds, by kind or by flow. A kind that does not
 * flow is only ever placed where it is named (a list item, inside a list);
 * an unmovable one (a fixture, a comment) is tolerated in any container,
 * since the editor carries it but never places it.
 */
export const allows = (schema: Schema, parent: string, child: string): boolean => {
  const contains = ruleOf(schema, parent).contains;
  if (contains === null) return false;
  if (contains.includes(child)) return true;
  const { flow, movable } = ruleOf(schema, child);
  if (flow === "none") return !movable;
  return contains.some((entry) =>
    entry === "@any"
    || (entry === "@block" && flow === "block")
    || (entry === "@inline" && flow === "inline"));
};

/** A fixture: neither placed nor flowing (frontmatter, imports); the editor never moves, wraps or places it. */
export const isFixture = (schema: Schema, kind: string): boolean => {
  const rule = ruleOf(schema, kind);
  return !rule.movable && rule.flow === "none";
};

/** Every place a tree breaks its schema, as "<parent id> <parent kind> ∌ <child kind>"; empty when valid. */
export const violations = (schema: Schema, root: AstNode): readonly string[] => {
  const found: string[] = [];
  walk(root, (node, parent) => {
    if (parent !== null && !allows(schema, parent.kind, node.kind)) found.push(`${parent.id} ${parent.kind} ∌ ${node.kind}`);
  });
  return found;
};
