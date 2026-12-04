/**
 * The test model shared by the prose editor's fuzz suites: a prose-like
 * schema, random documents built as a model tree (every leaf's text unique,
 * so nodes can be followed through an edit), a printer to tree source, and a
 * test-only reader of that subset (`oracle`) emitting the compiler's
 * `forester query syntax` shape with byte ranges (checked against forester in
 * prose-editor.test.ts).
 */
import fc from "fast-check";
import type { AstNode } from "../prose/ast";
import { fromSyntax, type SyntaxNode } from "../prose/from-syntax";
import { allows, ruleOf, type Schema } from "../prose/schema";

export const RUNS = Number(process.env["FUZZ_RUNS"] ?? 300);
export const SEED = 20_261_126;

// A prose-like schema: what the generator makes and the editor enforces.
export const SCHEMA: Schema = {
  kinds: {
    "#root": { flow: "none", movable: false, contains: ["@block"] },
    p: { flow: "block", movable: true, contains: ["@inline"] },
    ul: { flow: "block", movable: true, contains: ["li"] },
    ol: { flow: "block", movable: true, contains: ["li"] },
    li: { flow: "none", movable: true, contains: ["@inline", "@block"] },
    blockquote: { flow: "block", movable: true, contains: ["p", "ul", "ol", "hr"] },
    hr: { flow: "block", movable: true, contains: null },
    em: { flow: "inline", movable: false, contains: ["#text"] },
    "#text": { flow: "inline", movable: false, contains: null },
    "#math-inline": { flow: "inline", movable: false, contains: null },
  },
  fallback: { flow: "none", movable: false, contains: null },
};

// li flows "none" in the table (so it may only be placed by name), but the
// editor and model must agree that only lists hold it.
export const allowsHere = (parent: string, child: string): boolean =>
  child === "li" ? parent === "ul" || parent === "ol" : allows(SCHEMA, parent, child);

// --- the model ---------------------------------------------------------------

export interface Model {
  readonly uid: number;
  readonly kind: string;
  readonly text?: string;
  children: Model[];
}

let nextUid = 0;
export const leaf = (kind: string): Model => {
  nextUid += 1;
  const text = kind === "#math-inline" ? `#{x${nextUid}}` : `w${nextUid}`;
  return { uid: nextUid, kind, text, children: [] };
};
export const node = (kind: string, children: Model[]): Model => {
  nextUid += 1;
  return { uid: nextUid, kind, children };
};

/** Inline content that never puts two texts side by side (they would read back as one run). */
export const inlineArb = fc.array(fc.constantFrom("#text", "em", "#math-inline"), { minLength: 1, maxLength: 3 }).map((kinds) =>
  kinds.flatMap((k, i) => (i > 0 && k === "#text" && kinds[i - 1] === "#text" ? ["em"] : [k])));

export const buildInline = (kinds: readonly string[]): Model[] =>
  kinds.map((k) => (k === "em" ? node("em", [leaf("#text")]) : leaf(k)));

export type Shape = { readonly k: string; readonly c?: readonly Shape[]; readonly i?: readonly string[] };
export const shapeArb: fc.Arbitrary<Shape> = fc.letrec((tie) => ({
  block: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    inlineArb.map((i): Shape => ({ k: "p", i })),
    fc.constant<Shape>({ k: "hr" }),
    fc.record({ k: fc.constantFrom("ul", "ol"), c: fc.array(tie("item"), { minLength: 1, maxLength: 3 }) }) as fc.Arbitrary<Shape>,
    fc.record({ k: fc.constant("blockquote"), c: fc.array(tie("block"), { minLength: 1, maxLength: 2 }) }) as fc.Arbitrary<Shape>,
  ),
  item: fc.oneof(
    inlineArb.map((i): Shape => ({ k: "li", i })),
    fc.array(tie("block") as fc.Arbitrary<Shape>, { minLength: 1, maxLength: 2 }).map((c): Shape => ({ k: "li", c })),
  ),
})).block;

export const fromShape = (shape: Shape): Model => {
  if (shape.i !== undefined) return node(shape.k, buildInline(shape.i));
  if (shape.c !== undefined) {
    // No quote in a quote; and a generated container is never empty (it would print without braces).
    const kept = shape.c.filter((c) => shape.k !== "blockquote" || c.k !== "blockquote");
    return node(shape.k, (kept.length > 0 ? kept : [{ k: "p", i: ["#text"] }]).map(fromShape));
  }
  return node(shape.k, []);
};

export const docArb = fc.record({
  blocks: fc.array(shapeArb, { minLength: 1, maxLength: 4 }),
  // Non-ASCII in comments: the compiler's ranges are bytes, the editor's are string offsets.
  seps: fc.array(fc.constantFrom("\n", "\n\n", "\n% a comment\n", "\n\n\n", "\n% café ∘ 𝔸\n"), { minLength: 8, maxLength: 8 }),
}).map(({ blocks, seps }) => {
  nextUid = 0;
  return { root: node("#root", blocks.map(fromShape)), seps };
});

// --- printing and reading ----------------------------------------------------

export const print = (m: Model, indent: string, seps: readonly string[], top = false): string => {
  if (m.text !== undefined) return m.text;
  if (m.children.length === 0) return `\\${m.kind}`;
  const inline = m.children.every((c) => ruleOf(SCHEMA, c.kind).flow === "inline");
  if (inline) return `\\${m.kind}{${m.children.map((c) => print(c, "", seps)).join(" ")}}`;
  const inner = `${indent}  `;
  if (top) return m.children.map((c, i) => (i === 0 ? "" : seps[i % seps.length]!) + print(c, "", seps)).join("");
  return `\\${m.kind}{\n${m.children.map((c) => inner + print(c, inner, seps)).join("\n")}\n${indent}}`;
};

export const printDoc = (doc: { root: Model; seps: readonly string[] }): string => `\\title{T}\n${print(doc.root, "", doc.seps, true)}\n`;

/** A reader for the generated subset only, emitting `forester query syntax` nodes. Checked against forester below. */
export const oracle = (src: string): SyntaxNode[] => {
  let i = 0;
  const skipComment = (): void => {
    while (i < src.length && src[i] !== "\n") i += 1;
  };
  const command = (out: SyntaxNode[]): void => {
    const start = i + 1;
    i += 1;
    while (/[A-Za-z]/.test(src[i] ?? "")) i += 1;
    out.push({ kind: "ident", range: { start, end: i }, path: [src.slice(start, i)] });
    if (src[i] !== "{") return;
    const group = i;
    i += 1;
    const children = items(true);
    i += 1;
    out.push({ kind: "group", delim: "braces", range: { start: group, end: i }, children });
  };
  const math = (out: SyntaxNode[]): void => {
    const start = i;
    while (src[i] !== "}") i += 1;
    i += 1;
    out.push({ kind: "math", mode: "inline", range: { start, end: i }, children: [] });
  };
  const text = (out: SyntaxNode[]): void => {
    const start = i;
    const blank = /\s/.test(src[i]!);
    while (i < src.length && /\s/.test(src[i]!) === blank && !String.raw`\{}#%`.includes(src[i]!)) i += 1;
    out.push({ kind: "text", range: { start, end: i }, text: src.slice(start, i) });
  };
  function items(inGroup: boolean): SyntaxNode[] {
    const out: SyntaxNode[] = [];
    while (i < src.length && src[i] !== "}") {
      const ch = src[i]!;
      if (ch === "%") skipComment();
      else if (ch === "\\") command(out);
      else if (ch === "#" && src[i + 1] === "{") math(out);
      else text(out);
    }
    if (src[i] === "}" && !inGroup) throw new Error(`stray } at ${i}`);
    return out;
  }
  return toBytes(src, items(false));
};

/** The reader's string offsets as UTF-8 byte offsets, as the compiler reports them. */
export const toBytes = (src: string, nodes: SyntaxNode[]): SyntaxNode[] => {
  const byteAt = (i: number): number => Buffer.byteLength(src.slice(0, i));
  const convert = (n: SyntaxNode): SyntaxNode => ({
    ...n,
    range: n.range === null ? null : { start: byteAt(n.range.start), end: byteAt(n.range.end) },
    ...(n.children === undefined ? {} : { children: n.children.map(convert) }),
  });
  return nodes.map(convert);
};

export const parse = (src: string): AstNode => fromSyntax(SCHEMA, oracle(src), src);

/** A comparable view of a tree: kinds and leaf texts, no ranges or ids. */
export const shapeOf = (ast: AstNode, src: string): unknown =>
  ast.children.length === 0 && ast.body === null
    ? (ast.kind === "#text" || ast.kind === "#math-inline" ? src.slice(ast.range.start, ast.range.end) : ast.kind)
    : [ast.kind, ast.children.map((c) => shapeOf(c, src))];
export const modelShape = (m: Model): unknown =>
  m.text === undefined ? (m.children.length === 0 && ruleOf(SCHEMA, m.kind).contains === null ? m.kind : [m.kind, m.children.map(modelShape)]) : m.text;
// Every document starts with a \title fixture, which the model leaves out.
export const docShape = (root: Model): unknown => ["#root", ["title", ...root.children.map(modelShape)]];
/** A model index in `target` as an index in the parsed tree: the root has the title first. */
export const treeIndex = (root: Model, targetUid: number, index: number): number => (targetUid === root.uid ? index + 1 : index);

// The title fixture sits first in every document; model children are offset by one.
export const idsByUid = (root: Model, ast: AstNode): Map<number, string> => {
  const map = new Map<number, string>([[root.uid, ast.id]]);
  const go = (m: Model, a: AstNode, offset: number): void => {
    for (const [i, c] of m.children.entries()) {
      const child = a.children[i + offset];
      if (child === undefined) throw new Error(`model and tree differ under ${a.id}`);
      map.set(c.uid, child.id);
      go(c, child, 0);
    }
  };
  go(root, ast, 1);
  return map;
};

// --- the same move on the model ---------------------------------------------

export const findModel = (m: Model, uid: number): { node: Model; parent: Model | null } | null => {
  if (m.uid === uid) return { node: m, parent: null };
  for (const c of m.children) {
    if (c.uid === uid) return { node: c, parent: m };
    const found = findModel(c, uid);
    if (found !== null) return found;
  }
  return null;
};
export const contains = (m: Model, uid: number): boolean => m.uid === uid || m.children.some((c) => contains(c, uid));
export const clone = (m: Model): Model => ({ ...m, children: m.children.map(clone) });

/** Whether the model allows the move, by the schema alone. */
export const legal = (root: Model, uid: number, targetUid: number, index: number): boolean => {
  const found = findModel(root, uid);
  const target = findModel(root, targetUid)?.node;
  if (found?.parent == null || target === undefined) return false;
  if (!(ruleOf(SCHEMA, found.node.kind).movable
    && ruleOf(SCHEMA, target.kind).contains !== null
    && !contains(found.node, targetUid)
    && allowsHere(target.kind, found.node.kind)
    && index >= 0 && index <= target.children.length)) return false;
  // A block never lands between two inline nodes (it would split a line of text).
  const from = target === found.parent ? target.children.indexOf(found.node) : -1;
  if (from !== -1 && (index === from || index === from + 1)) return true;
  const rest = target.children.filter((c) => c !== found.node);
  const at = from !== -1 && index > from ? index - 1 : index;
  const isInline = (m: Model | undefined): boolean => m !== undefined && ruleOf(SCHEMA, m.kind).flow === "inline";
  return ruleOf(SCHEMA, found.node.kind).flow !== "block" || !(isInline(rest[at - 1]) && isInline(rest[at]));
};

export const moveModel = (root: Model, uid: number, targetUid: number, index: number): Model => {
  const next = clone(root);
  const { node: moved, parent } = findModel(next, uid)!;
  const target = findModel(next, targetUid)!.node;
  const from = parent!.children.indexOf(moved);
  const insertAt = target === parent && index > from ? index - 1 : index;
  parent!.children.splice(from, 1);
  target.children.splice(insertAt, 0, moved);
  return next;
};

export const allUids = (m: Model): number[] => [m.uid, ...m.children.flatMap(allUids)];
export const leafTexts = (m: Model): string[] => (m.text === undefined ? m.children.flatMap(leafTexts) : [m.text]);
/** Occurrences of `needle` as a whole token (so w1 is not counted inside w12). */
export const count = (haystack: string, needle: string): number =>
  (haystack.match(/#\{[^}]*\}|\w+/g) ?? []).filter((token) => token === needle).length;

