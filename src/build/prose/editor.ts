/**
 * The schema-driven AST editor: structural edits as byte splices against the
 * original source, refused when the result would break the schema. Pure; the
 * page editor and the AST view both go through it.
 *
 * Never reprints: an edit cuts and inserts existing source bytes, so every byte
 * it does not touch stays as written. The one judgement is separators. A moved
 * node carries the separator it had with its neighbour (so moving it back
 * restores the file byte for byte), with the indentation of that separator's
 * last line, and of the node's own continuation lines, shifted to the target's.
 *
 * The invariants its fuzz tests check (src/build/__tests__/prose-editor.test.ts):
 * the result satisfies the schema, splits no line of text and puts nothing
 * above a container's header; re-parsing the new source gives the edited
 * tree; a no-op move changes nothing; a move and its reverse restore the bytes;
 * nodes an edit does not touch keep their bytes; a refused edit changes nothing.
 */

import { findNode, isWithin, parentOf, type AstNode, type Range } from "./ast";
import { allows, countProblem, isFixture, ruleOf, type Schema } from "./schema";

export interface Splice {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export type EditResult =
  | { readonly ok: true; readonly splices: readonly Splice[]; readonly source: string }
  | { readonly ok: false; readonly reason: string };

const refuse = (reason: string): EditResult => ({ ok: false, reason });

/**
 * Apply splices that refer to the same original source. Applied from the end
 * backwards; at one position a removal goes before an insertion, so the
 * insertion is not swallowed by it.
 */
export const applySplices = (source: string, splices: readonly Splice[]): string => {
  const ordered = [...splices].sort((a, b) => b.start - a.start || (b.end - b.start) - (a.end - a.start));
  let out = source;
  for (const s of ordered) out = out.slice(0, s.start) + s.text + out.slice(s.end);
  return out;
};

/** The splices as one replacement of the smallest range covering them, for a single stale-checked write. */
export const mergeSplices = (source: string, splices: readonly Splice[]): Splice | null => {
  if (splices.length === 0) return null;
  const start = Math.min(...splices.map((s) => s.start));
  const end = Math.max(...splices.map((s) => s.end));
  const shifted = splices.map((s) => ({ ...s, start: s.start - start, end: s.end - start }));
  return { start, end, text: applySplices(source.slice(start, end), shifted) };
};

/** Leading spaces and tabs of the line containing `offset`. */
export const indentAt = (source: string, offset: number): string => {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  return /^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? "";
};

/**
 * `text` with each continuation line's indentation moved from `from` to `to`,
 * or unchanged when some line would not survive the shift (so the move stays
 * reversible).
 */
export const reindent = (text: string, from: string, to: string): string => {
  if (from === to || !text.includes("\n")) return text;
  const lines = text.split("\n");
  const rest = lines.slice(1);
  if (rest.some((line) => line.trim() !== "" && !line.startsWith(from))) return text;
  return [lines[0], ...rest.map((line) => (line.trim() === "" ? line : to + line.slice(from.length)))].join("\n");
};

/**
 * The indentation a container gives its children: that of its first child
 * written on a line of its own, or null when none is. One odd line among them
 * (a child indented deeper than its siblings) does not decide it.
 */
export const childIndent = (source: string, children: readonly AstNode[]): string | null => {
  for (const child of children) {
    const lineStart = source.lastIndexOf("\n", child.range.start - 1) + 1;
    const before = source.slice(lineStart, child.range.start);
    if (/^[ \t]*$/.test(before)) return before;
  }
  return null;
};

/** A separator's final line indentation replaced by `indent` (a separator ending "\n  " becomes "\n" + indent). */
export const reindentSeparator = (sep: string, indent: string): string => {
  const nl = sep.lastIndexOf("\n");
  if (nl === -1 || sep.slice(nl + 1).trim() !== "") return sep;
  return sep.slice(0, nl + 1) + indent;
};

interface Removal {
  readonly splice: Splice;
  /** The separator that leaves with the node, from the source. */
  readonly separator: string | null;
}

/**
 * Cut a node from its parent, with the separator before it (or, for a first
 * child, the one after it), so the line of every remaining neighbour keeps
 * the whitespace it was written with. The first node after a header of
 * `header` fixtures counts as a first child: the space after the header (a
 * blank line under `\import`, say) stays after the header.
 */
const removal = (source: string, siblings: readonly AstNode[], index: number, header = 0): Removal => {
  const node = siblings[index]!;
  const previous = index === header && siblings[index + 1] !== undefined ? undefined : siblings[index - 1];
  if (previous !== undefined) {
    return { splice: { start: previous.range.end, end: node.range.end, text: "" }, separator: source.slice(previous.range.end, node.range.start) };
  }
  const next = siblings[index + 1];
  if (next !== undefined) {
    return { splice: { start: node.range.start, end: next.range.start, text: "" }, separator: source.slice(node.range.end, next.range.start) };
  }
  return { splice: { start: node.range.start, end: node.range.end, text: "" }, separator: null };
};

const defaultSeparator = (schema: Schema, kind: string, indent: string): string =>
  ruleOf(schema, kind).flow === "inline" ? " " : `\n${indent}`;

/**
 * How many children open the container as its header: the leading run of
 * fixtures (title, taxon, imports, metadata) that nothing is moved above.
 */
const leadingFixtures = (schema: Schema, children: readonly AstNode[]): number => {
  const index = children.findIndex((c) => !isFixture(schema, c.kind));
  return index === -1 ? children.length : index;
};

/**
 * Whether putting a `kind` node at `insertAt` among `siblings` would split a run of
 * inline content: a block may go before, after or between blocks, and next to
 * text, but not between two inline nodes, which read as one line.
 */
const splitsText = (schema: Schema, kind: string, siblings: readonly AstNode[], insertAt: number): boolean => {
  if (ruleOf(schema, kind).flow !== "block") return false;
  const isInline = (n: AstNode | undefined): boolean => n !== undefined && ruleOf(schema, n.kind).flow === "inline";
  return isInline(siblings[insertAt - 1]) && isInline(siblings[insertAt]);
};

/**
 * Move node `id` to be child `index` of `targetId`, where `index` counts the
 * target's children as they are now (so for a move within one parent, `i` and
 * `i + 1` both mean "where it is", and change nothing).
 */
/** Why a `kind` node may not go at `insertAt` among `siblings` (the target's children without it), or null. */
const placementProblem = (schema: Schema, target: AstNode, kind: string, siblings: readonly AstNode[], insertAt: number): string | null => {
  if (insertAt < leadingFixtures(schema, siblings)) return `content goes after the ${target.kind}'s header`;
  if (splitsText(schema, kind, siblings, insertAt)) return "a block cannot go inside a line of text";
  return null;
};

/**
 * The splice that puts `text` (a node's source, its continuation lines
 * indented by `ownIndent`) at `insertAt` among `siblings` in `target`, with
 * `carried` as its separator (the one it left with, or null for a default).
 */
const place = (
  schema: Schema, source: string, target: AstNode & { readonly body: Range },
  siblings: readonly AstNode[], insertAt: number, kind: string, text: string, ownIndent: string, carried: string | null,
): Splice => {
  // The first content after a header counts as first, as in `removal`: the header's trailing space stays put.
  const header = leadingFixtures(schema, siblings);
  const firstAfterHeader = insertAt === header && siblings[insertAt] !== undefined;
  const previous = firstAfterHeader ? undefined : siblings[insertAt - 1];
  const first = firstAfterHeader ? siblings[insertAt] : siblings[0];
  if (previous !== undefined) {
    // After a sibling: separator, then node, mirroring the cut (which takes the
    // separator before a node), at the container's usual indentation.
    const indent = childIndent(source, siblings) ?? indentAt(source, previous.range.start);
    const separator = reindentSeparator(carried ?? defaultSeparator(schema, kind, indent), indent);
    return { start: previous.range.end, end: previous.range.end, text: separator + reindent(text, ownIndent, indent) };
  }
  if (first === undefined) {
    // An empty target: where a lone child sits, after the body's first line
    // break and its indentation (`{\n  X\n}`), or after leading spaces; the
    // rest of the whitespace stays around it.
    const body = source.slice(target.body.start, target.body.end);
    const lead = /^[ \t]*\n[ \t]*/.exec(body)?.[0] ?? /^\s*/.exec(body)?.[0] ?? "";
    const indent = lead.includes("\n") ? lead.slice(lead.lastIndexOf("\n") + 1) : indentAt(source, target.body.start);
    const at = target.body.start + lead.length;
    return { start: at, end: at, text: reindent(text, ownIndent, indent) };
  }
  // First: the node takes the first child's place and the separator leads
  // into that child's line, so both keep that line's indentation.
  const indent = indentAt(source, first.range.start);
  const separator = reindentSeparator(carried ?? defaultSeparator(schema, kind, indent), indent);
  return { start: first.range.start, end: first.range.start, text: reindent(text, ownIndent, indent) + separator };
};

const withBody = (node: AstNode): node is AstNode & { readonly body: Range } => node.body !== null;

const done = (source: string, splices: readonly Splice[]): EditResult => ({ ok: true, splices, source: applySplices(source, splices) });

/**
 * Move node `id` to be child `index` of `targetId`, where `index` counts the
 * target's children as they are now (so for a move within one parent, `i` and
 * `i + 1` both mean "where it is", and change nothing).
 */
export const move = (schema: Schema, root: AstNode, source: string, id: string, targetId: string, index: number): EditResult => {
  const node = findNode(root, id);
  const parent = parentOf(root, id);
  const target = findNode(root, targetId);
  if (node === null || parent === null) return refuse(`no movable node ${id}`);
  if (target === null) return refuse(`no target ${targetId}`);
  if (!ruleOf(schema, node.kind).movable) return refuse(`${node.kind} is fixed where it is written`);
  if (!withBody(target)) return refuse(`${target.kind} holds no editable content`);
  if (isWithin(target.id, node.id)) return refuse("a node cannot move into itself");
  if (!allows(schema, target.kind, node.kind)) return refuse(`${target.kind} may not contain ${node.kind}`);
  if (index < 0 || index > target.children.length) return refuse(`index ${index} is outside ${target.kind}`);

  // A column may swap places with its sibling, but not leave its \cols or join another.
  const counted = target.id === parent.id ? null : countProblem(schema, parent.kind, node.kind, -1) ?? countProblem(schema, target.kind, node.kind, 1);
  if (counted !== null) return refuse(counted);

  const from = parent.children.indexOf(node);
  if (target.id === parent.id && (index === from || index === from + 1)) return { ok: true, splices: [], source };

  const remaining = target.children.filter((c) => c.id !== node.id);
  const insertAt = target.id === parent.id && index > from ? index - 1 : index;
  const problem = placementProblem(schema, target, node.kind, remaining, insertAt);
  if (problem !== null) return refuse(problem);

  const cut = removal(source, parent.children, from, leadingFixtures(schema, parent.children));
  const text = source.slice(node.range.start, node.range.end);
  const insert = place(schema, source, target, remaining, insertAt, node.kind, text, indentAt(source, node.range.start), cut.separator);
  return done(source, [cut.splice, insert]);
};

/**
 * Where a node `move` moved now sits in the new source, as a string range
 * that holds it and the whitespace around it: the inserted text, shifted by
 * the cut when the cut came before it. Null for a move that changed nothing.
 */
export const movedRegion = (result: EditResult): Range | null => {
  if (!result.ok || result.splices.length !== 2) return null;
  const [cut, inserted] = result.splices as readonly [Splice, Splice];
  const at = inserted.start >= cut.end ? inserted.start - (cut.end - cut.start) : inserted.start;
  return { start: at, end: at + inserted.text.length };
};

/**
 * Insert a new node of `kind`, written as `text` (its continuation lines
 * unindented), as child `index` of `targetId`.
 */
export const insert = (schema: Schema, root: AstNode, source: string, targetId: string, index: number, kind: string, text: string): EditResult => {
  const target = findNode(root, targetId);
  if (target === null) return refuse(`no target ${targetId}`);
  if (!ruleOf(schema, kind).movable) return refuse(`${kind} is not content the editor places`);
  if (!withBody(target)) return refuse(`${target.kind} holds no editable content`);
  if (!allows(schema, target.kind, kind)) return refuse(`${target.kind} may not contain ${kind}`);
  if (index < 0 || index > target.children.length) return refuse(`index ${index} is outside ${target.kind}`);
  const counted = countProblem(schema, target.kind, kind, 1);
  if (counted !== null) return refuse(counted);
  const problem = placementProblem(schema, target, kind, target.children, index);
  if (problem !== null) return refuse(problem);
  return done(source, [place(schema, source, target, target.children, index, kind, text, "", null)]);
};

/** The source of a container of `kind` around `inner`: on lines of its own when `inner` is blocks, else inline. */
const wrapped = (kind: string, inner: string, block: boolean, indent: string): string =>
  block ? `\\${kind}{\n${indent}  ${reindent(inner, indent, `${indent}  `)}\n${indent}}` : `\\${kind}{${inner}}`;

/**
 * Wrap children `from` to `to` (exclusive) of `parentId` in a new `kind`
 * container (`\blockquote{…}` around paragraphs, `\em{…}` around text). The
 * bytes between them come along as they are.
 */
export const wrap = (schema: Schema, root: AstNode, source: string, parentId: string, from: number, to: number, kind: string): EditResult => {
  const parent = findNode(root, parentId);
  if (parent === null) return refuse(`no parent ${parentId}`);
  const run = parent.children.slice(from, to);
  const first = run[0];
  const last = run.at(-1);
  if (first === undefined || last === undefined || from < 0 || to > parent.children.length) return refuse("nothing to wrap");
  const rule = ruleOf(schema, kind);
  if (rule.contains === null || !rule.movable) return refuse(`${kind} is not a container the editor places`);
  if (!allows(schema, parent.kind, kind)) return refuse(`${parent.kind} may not contain ${kind}`);
  const stray = run.find((c) => isFixture(schema, c.kind) || !allows(schema, kind, c.kind));
  if (stray !== undefined) return refuse(`${kind} may not hold ${stray.kind}`);
  const others = parent.children.filter((c) => !run.includes(c));
  const problem = placementProblem(schema, parent, kind, others, from);
  if (problem !== null) return refuse(problem);
  const block = rule.flow !== "inline";
  const inner = source.slice(first.range.start, last.range.end);
  return done(source, [{ start: first.range.start, end: last.range.end, text: wrapped(kind, inner, block, indentAt(source, first.range.start)) }]);
};

/**
 * Replace container `id` by its children (the inverse of `wrap`): its body
 * without the line break and indentation that open and close it, shifted to
 * the container's own indentation.
 */
export const unwrap = (schema: Schema, root: AstNode, source: string, id: string): EditResult => {
  const node = findNode(root, id);
  const parent = parentOf(root, id);
  if (node === null || parent === null) return refuse(`no node ${id}`);
  if (!ruleOf(schema, node.kind).movable || node.body === null) return refuse(`${node.kind} cannot be unwrapped`);
  if (node.children.length === 0) return refuse(`${node.kind} is empty`);
  const stray = node.children.find((c) => !allows(schema, parent.kind, c.kind));
  if (stray !== undefined) return refuse(`${parent.kind} may not contain ${stray.kind}`);
  const indent = indentAt(source, node.range.start);
  const body = source.slice(node.body.start, node.body.end);
  const open = /^[ \t]*\n([ \t]*)/.exec(body);
  const close = /\n[ \t]*$/.exec(body);
  const inner = open !== null && close !== null
    ? reindent(body.slice(open[0].length, close.index), open[1] ?? "", indent)
    : body;
  return done(source, [{ start: node.range.start, end: node.range.end, text: inner }]);
};

/**
 * `range` with the line it stands on, when nothing else is on that line (with
 * the newline that ends it, or for the last line the one before it); else
 * `range` alone.
 */
export const ownLine = (source: string, range: Range): Range => {
  const lineStart = source.lastIndexOf("\n", range.start - 1) + 1;
  const newline = source.indexOf("\n", range.end);
  const lineEnd = newline === -1 ? source.length : newline + 1;
  const alone = source.slice(lineStart, range.start).trim() === "" && source.slice(range.end, lineEnd).trim() === "";
  if (!alone) return range;
  return newline === -1 && lineStart > 0 ? { start: lineStart - 1, end: lineEnd } : { start: lineStart, end: lineEnd };
};

/**
 * Delete node `id`, with one adjacent separator. A separator holding anything
 * but whitespace (a `%` comment above the block) is not the node's to take:
 * then only the node's own line goes.
 */
export const remove = (schema: Schema, root: AstNode, source: string, id: string): EditResult => {
  const node = findNode(root, id);
  const parent = parentOf(root, id);
  if (node === null || parent === null) return refuse(`no removable node ${id}`);
  if (!ruleOf(schema, node.kind).movable) return refuse(`${node.kind} is fixed where it is written`);
  const counted = countProblem(schema, parent.kind, node.kind, -1);
  if (counted !== null) return refuse(`${counted}, so one cannot be removed alone`);
  const cut = removal(source, parent.children, parent.children.indexOf(node), leadingFixtures(schema, parent.children)).splice;
  const taken = source.slice(cut.start, node.range.start) + source.slice(node.range.end, cut.end);
  const splice = taken.trim() === "" ? cut : { ...ownLine(source, node.range), text: "" };
  return { ok: true, splices: [splice], source: applySplices(source, [splice]) };
};
