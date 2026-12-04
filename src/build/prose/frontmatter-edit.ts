/**
 * A section's title and taxon, read and rewritten on forester's parse
 * (TASK-1.16.2): the `\title{…}` and `\taxon{…}` fixtures of the file's root
 * or of an inline `\subtree{…}`. Setting a field replaces its argument and
 * nothing else; setting one the section lacks adds it on a line of its own
 * after the section's leading frontmatter (a taxon after the title); setting
 * one to nothing removes its line.
 *
 * The value is forester markup written into braces, so it must keep every
 * group balanced and hold no comment (`%` would swallow the closing brace);
 * the dev server also parses the result with forester before writing it.
 */

import { findNode, type AstNode } from "./ast";
import { applySplices, indentAt, ownLine, type EditResult, type Splice } from "./editor";
import { unbalancedGroup } from "./forester-groups";
import { isFixture, type Schema } from "./schema";

export type Field = "title" | "taxon";
export const FIELDS: readonly Field[] = ["title", "taxon"];

export const isField = (value: unknown): value is Field => value === "title" || value === "taxon";

/** A field as written: its argument's text and where it lies, or null when the section has none. */
export interface FieldSource {
  readonly value: string;
  /** The argument inside the braces. */
  readonly arg: { readonly start: number; readonly end: number };
  readonly node: AstNode;
}

const CONTAINERS = new Set(["#root", "subtree"]);

const OPENER: Readonly<Record<Field, RegExp>> = { title: /^\\title\s*\{/, taxon: /^\\taxon\s*\{/ };

/** The section `id` (the root or an inline subtree), or null. */
export const sectionOf = (root: AstNode, id: string): AstNode | null => {
  const node = findNode(root, id);
  return node !== null && CONTAINERS.has(node.kind) && node.body !== null ? node : null;
};

/** `field` of section `id` as written; null when it has none, undefined when `id` is no section. */
export const readField = (root: AstNode, source: string, id: string, field: Field): FieldSource | null | undefined => {
  const section = sectionOf(root, id);
  if (section === null) return undefined;
  const node = section.children.find((c) => c.kind === field);
  if (node === undefined) return null;
  const text = source.slice(node.range.start, node.range.end);
  const open = OPENER[field].exec(text);
  // Anything other than one braced argument is left as it is.
  if (open === null || !text.endsWith("}")) return null;
  const arg = { start: node.range.start + open[0].length, end: node.range.end - 1 };
  return { value: source.slice(arg.start, arg.end), arg, node };
};

/** Why `value` cannot be written as a field's argument, or null. Newlines are folded by `normalise` first. */
export const valueProblem = (value: string): string | null => {
  const group = unbalancedGroup(value);
  if (group !== null) return group;
  if (/(?:^|[^\\])(?:\\\\)*%/.test(value)) return String.raw`a % starts a comment here: write \% for a percent sign`;
  if (/\\$/.test(value.replace(/(?:\\\\)+$/, ""))) return "a backslash at the end would escape the closing brace";
  return null;
};

/** A field's value on one line, without the space around it. */
export const normalise = (value: string): string => value.replace(/\s*\n\s*/g, " ").trim();

const refuse = (reason: string): EditResult => ({ ok: false, reason });

const done = (source: string, splices: readonly Splice[]): EditResult => ({ ok: true, splices, source: applySplices(source, splices) });

/** The section's leading run of fixtures: its frontmatter, before any content. */
export const leadingFixtures = (schema: Schema, section: AstNode): readonly AstNode[] => {
  const firstContent = section.children.findIndex((c) => !isFixture(schema, c.kind));
  return firstContent === -1 ? section.children : section.children.slice(0, firstContent);
};

/** `text` on a line of its own after `after` (a fixture of the section), or first in the section when none is given. */
export const lineAfter = (section: AstNode, source: string, after: AstNode | undefined, text: string): Splice => {
  if (after !== undefined) return { start: after.range.end, end: after.range.end, text: `\n${indentAt(source, after.range.start)}${text}` };
  const body = section.body!;
  if (section.kind === "#root") return { start: body.start, end: body.start, text: `${text}\n` };
  // First in a subtree: on its own line at the indentation of what follows, or one step in from the subtree.
  const first = section.children[0];
  const indent = first === undefined ? `${indentAt(source, section.range.start)}  ` : indentAt(source, first.range.start);
  return { start: body.start, end: body.start, text: `\n${indent}${text}` };
};

/** Where a field the section lacks goes: a taxon after the title, a title before the taxon, else after the last leading fixture, else first. */
const addition = (schema: Schema, section: AstNode, source: string, field: Field, value: string): Splice => {
  const text = `\\${field}{${value}}`;
  const leading = leadingFixtures(schema, section);
  const taxon = field === "title" ? leading.find((c) => c.kind === "taxon") : undefined;
  if (taxon !== undefined) return { start: taxon.range.start, end: taxon.range.start, text: `${text}\n${indentAt(source, taxon.range.start)}` };
  const title = field === "taxon" ? leading.find((c) => c.kind === "title") : undefined;
  return lineAfter(section, source, title ?? leading.at(-1), text);
};

/**
 * Set `field` of section `id` to `value` (folded onto one line): its argument
 * replaced, the field added where missing, or its line removed when `value`
 * is empty.
 */
export const setField = (schema: Schema, root: AstNode, source: string, id: string, field: Field, value: string): EditResult => {
  const section = sectionOf(root, id);
  if (section === null) return refuse(`${id} is not a section with frontmatter`);
  const next = normalise(value);
  const problem = valueProblem(next);
  if (problem !== null) return refuse(problem);
  const current = readField(root, source, id, field);
  if (current === undefined) return refuse(`${id} is not a section with frontmatter`);
  const written = section.children.find((c) => c.kind === field);
  if (current === null && written !== undefined) return refuse(`this ${field} is not written as one braced argument`);
  if (current === null) return next === "" ? done(source, []) : done(source, [addition(schema, section, source, field, next)]);
  if (next === current.value) return done(source, []);
  if (next === "") return done(source, [{ ...ownLine(source, current.node.range), text: "" }]);
  return done(source, [{ ...current.arg, text: next }]);
};
