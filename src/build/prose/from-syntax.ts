/**
 * The editor's tree (./ast.ts) from the compiler's parse of a tree file
 * (`forester query syntax FILE`, the fork's Forester_parser.Code_json).
 *
 * A command application is an `ident` followed by its argument groups, as the
 * parser leaves them, square ones only before the first braced one: the node
 * spans the backslash to the end of the last argument (see `withBackslash`).
 * If the schema makes the command a container, its children are the contents
 * of its last braced argument; a raw group (`\texfig!{…}`, a `verbatim` node
 * right after the identifier) is an opaque argument. A `\subtree` is a node of
 * kind "subtree" whose body is its braces. Whitespace-only text between nodes
 * is not a node: separators are whatever bytes lie between sibling ranges, so
 * nothing between them is lost or invented.
 *
 * Inline content written straight inside a container that holds only blocks
 * (a tree's top level, a subtree: `\strong{…} #{…}` with no `\p` around it)
 * is grouped, run by run, into a node of kind "#loose" whose range and body
 * span the run, when the schema names that kind. The page draws each run as
 * a paragraph (src/build/render/content.ts, p.loose), and the editor edits it
 * as one; the file keeps it as written.
 *
 * The compiler's ranges are UTF-8 byte offsets; the tree this builds is in
 * offsets into the JavaScript string (UTF-16 code units), which is what the
 * editor slices. Convert back with `byteOffsets` before writing to disk.
 */

import type { AstNode, Range } from "./ast";
import { allows, ruleOf, type Schema } from "./schema";

/** One node of `forester query syntax` output. Fields beyond kind/range depend on the kind. */
export interface SyntaxNode {
  readonly kind: string;
  readonly range: Range | null;
  readonly children?: readonly SyntaxNode[];
  readonly parts?: readonly (readonly SyntaxNode[])[];
  readonly path?: readonly string[];
  readonly delim?: "braces" | "squares" | "parens";
  readonly mode?: "inline" | "display";
  readonly text?: string;
  readonly name?: string;
  readonly prefix?: string | null;
}

/** One file's entry in `forester query syntax` output. */
export type SyntaxFile =
  | { readonly file: string; readonly ok: true; readonly code: readonly SyntaxNode[] }
  | { readonly file: string; readonly ok: false; readonly error: string };

export const ROOT_KIND = "#root";
export const TEXT_KIND = "#text";
/** A run of inline nodes written straight inside a container of blocks: no bytes of its own, the run's span. */
export const LOOSE_KIND = "#loose";

const isGroupArgument = (node: SyntaxNode | undefined): node is SyntaxNode & { range: Range } =>
  node?.kind === "group" && (node.delim === "braces" || node.delim === "squares") && node.range !== null;

/** A raw group (`!{…}`) written straight after the command it belongs to. */
const isRawArgument = (node: SyntaxNode | undefined, previousEnd: number): node is SyntaxNode & { range: Range } =>
  node?.kind === "verbatim" && node.range !== null && node.range.start === previousEnd;

const isBlankText = (node: SyntaxNode): boolean => node.kind === "text" && (node.text ?? "").trim() === "";

/** The kind a leaf syntax node stands for, other than text and commands. */
const leafKind = (node: SyntaxNode): string => {
  if (node.kind !== "math") return `#${node.kind}`;
  return node.mode === "display" ? "#math-display" : "#math-inline";
};

/** A node to make: its kind, range, body and the syntax its children come from. */
interface Piece {
  readonly kind: string;
  readonly range: Range;
  readonly body: Range | null;
  readonly inner: readonly SyntaxNode[];
}

type Located = SyntaxNode & { readonly range: Range };

/**
 * The text run starting at `i` and the index after it. The parser splits text
 * at spaces; a run is the consecutive text pieces from the first non-blank one
 * to the last, so blank pieces at either end stay separators rather than
 * becoming part of it.
 */
const readText = (code: readonly SyntaxNode[], i: number): { piece: Piece | null; next: number } => {
  let first = -1;
  let last = -1;
  let j = i;
  for (; j < code.length && code[j]!.kind === "text" && code[j]!.range !== null; j += 1) {
    if (isBlankText(code[j]!)) continue;
    if (first === -1) first = j;
    last = j;
  }
  if (first === -1) return { piece: null, next: j };
  const range = { start: (code[first] as Located).range.start, end: (code[last] as Located).range.end };
  return { piece: { kind: TEXT_KIND, range, body: null, inner: [] }, next: last + 1 };
};

/** The command application starting at `i`: the identifier and its argument groups. */
const readApplication = (schema: Schema, code: readonly SyntaxNode[], i: number): { piece: Piece; next: number } => {
  const head = code[i] as Located;
  const kind = head.kind === "ident" ? (head.path ?? []).join("/") : `${head.prefix ?? ""}:${head.name ?? ""}`;
  let j = i + 1;
  const args: Located[] = [];
  for (;;) {
    const next = code[j];
    if (!isGroupArgument(next) && !isRawArgument(next, (args.at(-1) ?? head).range.end)) break;
    // Square arguments come before the braced ones (`\subtree[addr]{…}`, `\def\x[a]{…}`): a square group after a braced one is what follows
    // the command, as forester renders it (`\strong{x}[[link]]` is the strong, then the link).
    if (next?.delim === "squares" && args.some((a) => a.delim === "braces")) break;
    args.push(next);
    j += 1;
  }
  const start = head.range.start;
  const end = args.at(-1)?.range.end ?? head.range.end;
  let lastBraces: Located | undefined;
  for (const arg of args) if (arg.delim === "braces") lastBraces = arg;
  // Children only for a container kind, from its last braced argument.
  const body = ruleOf(schema, kind).contains === null ? undefined : lastBraces;
  return {
    piece: {
      kind,
      range: { start, end },
      body: body === undefined ? null : { start: body.range.start + 1, end: body.range.end - 1 },
      inner: body?.children ?? [],
    },
    next: j,
  };
};

/**
 * A `\subtree[addr]{…}`: the body is what lies between the first `{` and
 * the closing brace that ends its range. In byte offsets, like the input.
 */
const readSubtree = (schema: Schema, node: Located, source: Uint8Array): Piece => {
  const open = source.indexOf(0x7B, node.range.start);
  const opaque = ruleOf(schema, "subtree").contains === null || open === -1 || open >= node.range.end;
  const body = opaque ? null : { start: open + 1, end: node.range.end - 1 };
  return { kind: "subtree", range: node.range, body, inner: node.children ?? [] };
};

/**
 * A node the lexer reached through a backslash (an identifier, `\import`,
 * `\put`, `\subtree`, `\startverb`, …) has a range that starts after it;
 * the node owns that backslash, so an edit never splits it from its name.
 * Text, groups and math never start that way, so they are left as they are.
 */
const withBackslash = (piece: Piece, bytes: Uint8Array): Piece =>
  piece.kind !== TEXT_KIND && bytes[piece.range.start - 1] === 0x5C
    ? { ...piece, range: { start: piece.range.start - 1, end: piece.range.end } }
    : piece;

/** A piece's ranges, from byte offsets to string offsets. */
const toStringOffsets = (piece: Piece, at: (byte: number) => number): Piece => ({
  ...piece,
  range: { start: at(piece.range.start), end: at(piece.range.end) },
  body: piece.body === null ? null : { start: at(piece.body.start), end: at(piece.body.end) },
});

/** The string offset of every UTF-8 byte offset in `source` that starts a character (and of its end). */
/** How many bytes UTF-8 spends on code point `cp`. */
const utf8Length = (cp: number): number => {
  if (cp < 0x80) return 1;
  if (cp < 0x8_00) return 2;
  return cp < 0x1_00_00 ? 3 : 4;
};

const stringOffsetTable = (source: string): ((byte: number) => number) => {
  const table = new Map<number, number>([[0, 0]]);
  let byte = 0;
  let index = 0;
  for (const ch of source) {
    const cp = ch.codePointAt(0)!;
    byte += utf8Length(cp);
    index += ch.length;
    table.set(byte, index);
  }
  return (b) => {
    const i = table.get(b);
    if (i === undefined) throw new Error(`byte offset ${b} is not on a character boundary`);
    return i;
  };
};

interface Reader {
  readonly schema: Schema;
  readonly bytes: Uint8Array;
  readonly at: (byte: number) => number;
}

/** `node` and its descendants with ids under `id`. */
const withId = (node: AstNode, id: string): AstNode => ({ ...node, id, children: node.children.map((c, i) => withId(c, `${id}.${String(i)}`)) });

/**
 * `nodes` (the children of a `parentKind`) with each run of inline nodes grouped into one LOOSE_KIND node, when
 * the parent holds blocks but not inline content and the schema names LOOSE_KIND; ids renumbered under `parentId`.
 */
const groupLoose = (schema: Schema, parentKind: string, nodes: readonly AstNode[], parentId: string): AstNode[] => {
  if (schema.kinds[LOOSE_KIND] === undefined || !allows(schema, parentKind, LOOSE_KIND) || allows(schema, parentKind, TEXT_KIND)) return [...nodes];
  const isInline = (n: AstNode): boolean => ruleOf(schema, n.kind).flow === "inline";
  if (!nodes.some(isInline)) return [...nodes];
  const out: AstNode[] = [];
  let run: AstNode[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    const range = { start: run[0]!.range.start, end: run.at(-1)!.range.end };
    out.push({ id: "", kind: LOOSE_KIND, range, body: range, children: run });
    run = [];
  };
  for (const node of nodes) {
    if (isInline(node)) { run.push(node); continue; }
    flush();
    out.push(node);
  }
  flush();
  return out.map((n, i) => withId(n, `${parentId}.${String(i)}`));
};

const build = (reader: Reader, code: readonly SyntaxNode[], parentId: string, parentKind: string): AstNode[] => {
  const out: AstNode[] = [];
  let i = 0;
  while (i < code.length) {
    const node = code[i]!;
    let read: { piece: Piece | null; next: number };
    if (node.range === null) read = { piece: null, next: i + 1 };
    else switch (node.kind) {
 case "text": {
 read = readText(code, i);
 break;
 }
 case "ident": 
 case "xml_ident": {
 read = readApplication(reader.schema, code, i);
 break;
 }
 case "subtree": {
 read = { piece: readSubtree(reader.schema, node as Located, reader.bytes), next: i + 1 };
 break;
 }
 default: { read = { piece: { kind: leafKind(node), range: node.range, body: null, inner: [] }, next: i + 1 };
 }
 }
    if (read.piece !== null) {
      const id = `${parentId}.${out.length}`;
      const { kind, range, body, inner } = toStringOffsets(withBackslash(read.piece, reader.bytes), reader.at);
      out.push({ id, kind, range, body, children: body === null ? [] : build(reader, inner, id, kind) });
    }
    i = read.next;
  }
  return groupLoose(reader.schema, parentKind, out, parentId);
};

/** The editor's tree for one parsed file (`source` is its text), its root spanning the whole source. */
export const fromSyntax = (schema: Schema, code: readonly SyntaxNode[], source: string): AstNode => {
  const reader = { schema, bytes: new TextEncoder().encode(source), at: stringOffsetTable(source) };
  const range = { start: 0, end: source.length };
  return { id: "r", kind: ROOT_KIND, range, body: range, children: build(reader, code, "r", ROOT_KIND) };
};

/** A string offset in `source` as a UTF-8 byte offset, for writing an edit back to the file. */
export const byteOffset = (source: string, index: number): number => new TextEncoder().encode(source.slice(0, index)).length;

/** `byteOffset` for many offsets into one source: a table built in one pass. */
export const byteOffsets = (source: string): ((index: number) => number) => {
  const table = new Uint32Array(source.length + 1);
  let byte = 0;
  let index = 0;
  for (const ch of source) {
    table[index] = byte;
    if (ch.length === 2) table[index + 1] = byte; // inside a surrogate pair: not a boundary, but defined
    byte += utf8Length(ch.codePointAt(0)!);
    index += ch.length;
  }
  table[index] = byte;
  return (i) => table[i]!;
};
