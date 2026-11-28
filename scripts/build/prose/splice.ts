/*
 * Editing source text by splices: each edit replaces one span of the text the
 * parse came from, so whatever no edit touches keeps its bytes (the "exact
 * printing" law the structured editors' parsers keep: mathpar.ts for
 * \infrule bodies, bnf.ts for \grammar bodies).
 */

export interface Span {
  readonly start: number;
  readonly end: number;
}

export interface Splice {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Apply splices that do not overlap, in any order. */
export const applySplices = (text: string, splices: readonly Splice[]): string => {
  let out = text;
  for (const s of [...splices].sort((a, b) => b.start - a.start)) out = out.slice(0, s.start) + s.text + out.slice(s.end);
  return out;
};

/** The whitespace the line holding `at` starts with: how far in its neighbours sit. */
export const indentAt = (text: string, at: number): string => {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))![0];
};

/** Replace the text a span covers. */
export const setText = (span: Span, text: string): Splice => ({ ...span, text });
