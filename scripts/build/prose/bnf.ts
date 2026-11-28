/*
 * The bodies of the forest's `\grammar{…}` macro, parsed with the position of
 * every piece and edited by splicing the original text, so whatever an edit
 * does not touch stays byte for byte as the author wrote it (the "exact
 * printing" law, as in mathpar.ts for `\infrule`).
 *
 * \grammar sets its body in simplebnf's `bnf` environment with
 * `prod-delim = {--}` (trees/base-macros.tree). The rules below mirror
 * simplebnf.sty (TeX Live 2025-10-24, v1.0.1) and are cited by its line:
 *
 *   body        := ws (`\startverb` inner `\stopverb` | inner) ws
 *   inner       := production? (`--` production?)*          sty:250, blank ones skipped sty:256
 *   production  := lhs relation rhs                          sty:193; exactly one relation, sty:205
 *   relation    := `::=` | `->` | `:in:`                     sty:62; found anywhere, `->` in an rhs is malformed
 *   lhs         := meta (`:` category)?                      sty:125-143; a second `:` is malformed
 *   rhs         := alternative? (`|` alternative?)*          sty:226; blank ones skipped sty:150
 *   alternative := expr (`:` annotation)?                    sty:168-181; a second `:` is malformed
 *
 * The separators split wherever they stand, math or not: `$|x|$` is three
 * alternatives, `$a -- b$` two productions, `$x : T$` an annotation. Outside
 * the subset (the parser says why): `//` (single-line-delim, sty:163; unused
 * in the forest), a TeX comment `%`, text before `\startverb` or after
 * `\stopverb`, and what LaTeX itself would reject.
 *
 * Empty cells: simplebnf skips a blank alternative or production (sty:150,
 * 256), so a row with nothing in it would vanish from the typeset grammar. An
 * empty cell is therefore written as `{}`, an empty TeX group that typesets as
 * nothing but is not blank (checked with pdflatex: `| {}` keeps its row).
 * `Cell.text` reports a lone `{}` as "", and every edit writes "" as `{}`.
 */

import { indentAt, setText, type Span, type Splice } from "./splice";

export { applySplices, setText, type Span, type Splice } from "./splice";

export interface Cell {
  /** Trimmed; a lone `{}` reads as "". */
  readonly text: string;
  /** The trimmed text; zero-length (after one space, when there is one) when the cell is empty. */
  readonly span: Span;
}

export interface Alternative {
  /** From its `|` (none on a first alternative written right after the relation) to the end of its last cell. */
  readonly span: Span;
  readonly expr: Cell;
  /** After `:`. */
  readonly annotation: Cell | null;
}

export interface Production {
  readonly span: Span;
  /** The metavariable (math). */
  readonly meta: Cell;
  /** After `:` in the LHS. */
  readonly category: Cell | null;
  /** "::=", "->" or ":in:". */
  readonly relation: Cell;
  readonly alternatives: readonly Alternative[];
  /** The `--` before and after this production (the nearest one, blank productions between skipped). */
  readonly delimBefore: Span | null;
  readonly delimAfter: Span | null;
}

export interface Grammar {
  readonly text: string;
  /** Between `\startverb` and `\stopverb`, or the whole body. */
  readonly inner: Span;
  readonly productions: readonly Production[];
}

export type GrammarResult = { readonly ok: true; readonly value: Grammar } | { readonly ok: false; readonly reason: string };

class Unsupported extends Error {}

const START_VERB = String.raw`\startverb`;
const STOP_VERB = String.raw`\stopverb`;
const PROD_DELIM = "--";
const RELATION = /::=|->|:in:/g;
const EMPTY = "{}";

const skipSpace = (text: string, at: number, limit = text.length): number => {
  let i = at;
  while (i < limit && /\s/.test(text[i]!)) i += 1;
  return i;
};

const trimEnd = (text: string, from: number, end: number): number => {
  let b = end;
  while (b > from && /\s/.test(text[b - 1]!)) b -= 1;
  return b;
};

const lineStart = (text: string, at: number): number => (at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1);

const lineEnd = (text: string, at: number): number => {
  const i = text.indexOf("\n", at);
  return i === -1 ? text.length : i;
};

/** The cell of the region `[from, to)`: its trimmed text, `{}` read as empty, an empty cell placed after a single space. */
const cellOf = (text: string, from: number, to: number): Cell => {
  const a = skipSpace(text, from, to);
  const b = trimEnd(text, a, to);
  if (a >= b) {
    const at = from < to && text[from] === " " ? from + 1 : from;
    return { text: "", span: { start: at, end: at } };
  }
  const raw = text.slice(a, b);
  return { text: raw === EMPTY ? "" : raw, span: { start: a, end: b } };
};

/** Every index of `needle` in `[from, to)`, not overlapping. */
const indicesOf = (text: string, needle: string, from: number, to: number): number[] => {
  const out: number[] = [];
  for (let i = text.indexOf(needle, from); i !== -1 && i + needle.length <= to; i = text.indexOf(needle, i + needle.length)) out.push(i);
  return out;
};

/** Pieces of `[from, to)` between the separators at `at` (each of `width` chars), with the separator before each piece. */
const pieces = (from: number, to: number, at: readonly number[], width: number): { from: number; to: number; sep: number | null }[] =>
  [from, ...at.map((i) => i + width)].map((start, k) => ({ from: start, to: at[k] ?? to, sep: k === 0 ? null : at[k - 1]! }));

const parseAlternative = (text: string, from: number, to: number, bar: number | null): Alternative => {
  if (text.slice(from, to).includes("//")) throw new Unsupported("// (single-line-delim) in an alternative");
  const colons = indicesOf(text, ":", from, to);
  if (colons.length > 1) throw new Unsupported(`Malformed alternative: "${text.slice(from, to).trim()}"`);
  const expr = cellOf(text, from, colons[0] ?? to);
  const annotation = colons.length === 1 ? cellOf(text, colons[0]! + 1, to) : null;
  return { span: { start: bar ?? expr.span.start, end: (annotation ?? expr).span.end }, expr, annotation };
};

const parseProduction = (text: string, from: number, to: number, delimBefore: Span | null, delimAfter: Span | null): Production => {
  const a = skipSpace(text, from, to);
  const b = trimEnd(text, a, to);
  const relations = [...text.slice(a, b).matchAll(RELATION)];
  if (relations.length === 0) throw new Unsupported(`No relation found in production: "${text.slice(a, b)}"`);
  if (relations.length > 1) throw new Unsupported(`Malformed production (${relations.length} relations): "${text.slice(a, b)}"`);
  const relStart = a + relations[0]!.index;
  const relEnd = relStart + relations[0]![0].length;
  const colons = indicesOf(text, ":", a, relStart);
  if (colons.length > 1) throw new Unsupported(`Malformed LHS: "${text.slice(a, relStart).trim()}"`);
  const alternatives = pieces(relEnd, b, indicesOf(text, "|", relEnd, b), 1)
    .filter((piece) => text.slice(piece.from, piece.to).trim() !== "")
    .map((piece) => parseAlternative(text, piece.from, piece.to, piece.sep));
  return {
    span: { start: a, end: b },
    meta: cellOf(text, a, colons[0] ?? relStart),
    category: colons.length === 1 ? cellOf(text, colons[0]! + 1, relStart) : null,
    relation: cellOf(text, relStart, relEnd),
    alternatives,
    delimBefore,
    delimAfter,
  };
};

/** Where the grammar's productions are: inside `\startverb … \stopverb` when the body has them, else the whole body. */
const innerOf = (text: string): Span => {
  const start = skipSpace(text, 0);
  let inner: Span = { start: 0, end: text.length };
  if (text.startsWith(START_VERB, start) && !/[A-Za-z]/.test(text[start + START_VERB.length] ?? "")) {
    const stop = text.lastIndexOf(STOP_VERB);
    if (stop < start + START_VERB.length) throw new Unsupported(String.raw`\startverb without \stopverb`);
    if (text.slice(stop + STOP_VERB.length).trim() !== "") throw new Unsupported(String.raw`text after \stopverb`);
    inner = { start: start + START_VERB.length, end: stop };
  } else if (text.includes(STOP_VERB)) {
    throw new Unsupported(String.raw`\stopverb without \startverb`);
  }
  if (text.slice(inner.start, inner.end).includes(START_VERB) || text.slice(inner.start, inner.end).includes(STOP_VERB)) throw new Unsupported("nested verbatim");
  return inner;
};

/** Refuse a TeX comment: `%` outside an escape would swallow the rest of its line. */
const rejectComments = (text: string): void => {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\\") i += 1;
    else if (text[i] === "%") throw new Unsupported("a TeX comment");
  }
};

/** Parse a `\grammar` body; why not, when it is outside the subset. */
export const parseGrammar = (text: string): GrammarResult => {
  try {
    rejectComments(text);
    const inner = innerOf(text);
    const delims = indicesOf(text, PROD_DELIM, inner.start, inner.end);
    const spans: Span[] = delims.map((d) => ({ start: d, end: d + PROD_DELIM.length }));
    const productions = pieces(inner.start, inner.end, delims, PROD_DELIM.length)
      .map((piece, k) => ({ ...piece, k }))
      .filter((piece) => text.slice(piece.from, piece.to).trim() !== "")
      .map((piece) => parseProduction(text, piece.from, piece.to, spans[piece.k - 1] ?? null, spans[piece.k] ?? null));
    return { ok: true, value: { text, inner, productions } };
  } catch (error) {
    if (error instanceof Unsupported) return { ok: false, reason: error.message };
    throw error;
  }
};

// ---- edits: each is a splice of the text; the result is parsed again by the caller

/** The text a cell holds when it is set to `text`: "" is written `{}`, so the row keeps its place. */
const written = (text: string): string => (text.trim() === "" ? EMPTY : text.trim());

/** Replace a cell's text (an empty `text` becomes `{}`). */
export const setCell = (cell: Cell, text: string): Splice => setText(cell.span, written(text));

/** Add ` : category` after the metavariable, change the category, or remove it with its colon (null). */
export const setCategory = (p: Production, category: string | null): Splice => {
  if (p.category !== null) {
    return category === null ? { start: p.meta.span.end, end: p.category.span.end, text: "" } : setCell(p.category, category);
  }
  const at = p.meta.span.end;
  return { start: at, end: at, text: category === null ? "" : ` : ${written(category)}` };
};

/** Add ` : annotation` after the expression, change the annotation, or remove it with its colon (null). */
export const setAnnotation = (a: Alternative, annotation: string | null): Splice => {
  if (a.annotation !== null) {
    return annotation === null ? { start: a.expr.span.end, end: a.annotation.span.end, text: "" } : setCell(a.annotation, annotation);
  }
  const at = a.expr.span.end;
  return { start: at, end: at, text: annotation === null ? "" : ` : ${written(annotation)}` };
};

/** Whether the alternative starts its line, and so can be added or removed as a line. */
const startsLine = (text: string, a: Alternative): boolean => text.slice(lineStart(text, a.span.start), a.span.start).trim() === "";

/** How far in the alternatives of production `p` sit: like the first one on its own line there, else like those of another production, else one step in from the LHS. */
const alternativeIndent = (g: Grammar, p: number): string => {
  const onOwnLine = (prod: Production): Alternative | undefined => prod.alternatives.find((a) => g.text[a.span.start] === "|" && startsLine(g.text, a));
  const sibling = onOwnLine(g.productions[p]!) ?? g.productions.map(onOwnLine).find((a) => a !== undefined);
  return sibling === undefined ? indentAt(g.text, g.productions[p]!.span.start) + "  " : indentAt(g.text, sibling.span.start);
};

/** `expr : annotation` as the new alternative's cells (an empty one is `{}`). */
const cellsText = (expr: string, annotation?: string): string => `${written(expr)}${annotation === undefined ? "" : ` : ${written(annotation)}`}`;

/**
 * Insert a `| expr : annotation` line before alternative `index` of production
 * `p` (`length`: after the last), indented like its siblings. Before a first
 * alternative that has no `|` of its own (`::= a`), the new one takes that
 * place and the old one gets its `|`.
 */
export const insertAlternative = (g: Grammar, p: number, index: number, expr: string, annotation?: string): Splice => {
  const prod = g.productions[p]!;
  const indent = alternativeIndent(g, p);
  const cells = cellsText(expr, annotation);
  if (index >= prod.alternatives.length) {
    const at = prod.alternatives.at(-1)?.span.end ?? prod.relation.span.end;
    return { start: at, end: at, text: `\n${indent}| ${cells}` };
  }
  const target = prod.alternatives[index]!;
  const at = target.span.start;
  if (g.text[at] !== "|") return { start: at, end: at, text: `${cells}\n${indent}| ` };
  if (startsLine(g.text, target)) {
    const ls = lineStart(g.text, at);
    return { start: ls, end: ls, text: `${indent}| ${cells}\n` };
  }
  return { start: at, end: at, text: `| ${cells} ` };
};

/** Remove alternative `index` of production `p`: its line, newline included, when it has the line to itself; else just its own text. */
export const removeAlternative = (g: Grammar, p: number, index: number): Splice => {
  const alt = g.productions[p]!.alternatives[index]!;
  const ls = lineStart(g.text, alt.span.start);
  const le = lineEnd(g.text, alt.span.end);
  if (!startsLine(g.text, alt) || g.text.slice(alt.span.end, le).trim() !== "") {
    // Inline: the spaces after it go too, so its neighbours keep their one space between.
    let end = alt.span.end;
    while (g.text[end] === " " || g.text[end] === "\t") end += 1;
    return { start: alt.span.start, end: end < le ? end : alt.span.end, text: "" };
  }
  if (le < g.text.length) return { start: ls, end: le + 1, text: "" };
  return { start: Math.max(0, ls - 1), end: le, text: "" };
};

/** What an alternative says, without its `|`: the part that moves when alternatives swap. */
const contentOf = (text: string, a: Alternative): Span => ({ start: text[a.span.start] === "|" ? skipSpace(text, a.span.start + 1) : a.span.start, end: a.span.end });

/** Swap alternatives `a` and `b` of production `p`: each one's content moves to the other's place, the `|`s stay. */
export const swapAlternatives = (g: Grammar, p: number, a: number, b: number): Splice[] => {
  const [x, y] = [contentOf(g.text, g.productions[p]!.alternatives[a]!), contentOf(g.text, g.productions[p]!.alternatives[b]!)];
  return [setText(x, g.text.slice(y.start, y.end)), setText(y, g.text.slice(x.start, x.end))];
};

/**
 * Insert a production before production `index` (`length`: after the last),
 * `meta : category ::=` and one `| expr` line, laid out like its neighbours,
 * with its `--` between it and the next production (or before it, when last).
 */
export const insertProduction = (g: Grammar, index: number, meta: string, category: string | null, expr: string): Splice => {
  const neighbour = Math.min(index, g.productions.length - 1);
  const relation = g.productions[neighbour]?.relation.text ?? "::=";
  if (neighbour < 0) {
    const indent = indentAt(g.text, g.inner.start) + "  ";
    return { start: g.inner.start, end: g.inner.start, text: `\n${indent}${written(meta)} ${relation}\n${indent}| ${written(expr)}` };
  }
  const indent = indentAt(g.text, g.productions[neighbour]!.span.start);
  const head = `${written(meta)}${category === null ? "" : ` : ${written(category)}`} ${relation}`;
  const text = `${head}\n${alternativeIndent(g, neighbour)}| ${written(expr)}`;
  if (index < g.productions.length) {
    const at = g.productions[index]!.span.start;
    return { start: at, end: at, text: `${text}\n${indent}${PROD_DELIM}\n${indent}` };
  }
  const at = g.productions[index - 1]!.span.end;
  return { start: at, end: at, text: `\n${indent}${PROD_DELIM}\n${indent}${text}` };
};

/** Remove production `index` with one adjacent `--` (the one after it, else the one before it). */
export const removeProduction = (g: Grammar, index: number): Splice => {
  const prod = g.productions[index]!;
  if (prod.delimAfter !== null) return { start: prod.span.start, end: skipSpace(g.text, prod.delimAfter.end, g.inner.end), text: "" };
  if (prod.delimBefore !== null) return { start: trimEnd(g.text, g.inner.start, prod.delimBefore.start), end: prod.span.end, text: "" };
  return { ...prod.span, text: "" };
};

/** Swap productions `a` and `b`: each one's text moves to the other's place; the `--`s stay. */
export const swapProductions = (g: Grammar, a: number, b: number): Splice[] => {
  const [x, y] = [g.productions[a]!.span, g.productions[b]!.span];
  return [setText(x, g.text.slice(y.start, y.end)), setText(y, g.text.slice(x.start, x.end))];
};
