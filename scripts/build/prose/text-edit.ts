/**
 * Editing the text of a paragraph (or list item, table cell) in place,
 * written back to its source: the pure half of scripts/dev/source-edit/text.ts.
 *
 * Decision (TASK-1.3): element granularity, re-derived, not spans on text
 * runs. The compiler already gives every inline element a source span
 * (formulas, markup, citations and, since forester c4b02a6, links), so a
 * paragraph's body is atoms (those elements, kept byte for byte) and the gaps
 * between them, and the gaps are exactly the text the reader sees between
 * the atoms. Text-run spans would add a span to every text node of the XML
 * for nothing this needs. An editor opens a paragraph only when each gap's
 * rendered text equals its source text, whitespace collapsed (`gapsAgree`),
 * so a mapping that would not round-trip is never written.
 *
 * Everything here is in UTF-8 bytes, as the spans are.
 */

export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/** A body cut at its atoms: `gaps.length === atoms.length + 1`. */
export interface Segments {
  readonly gaps: readonly string[];
  readonly atoms: readonly string[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Whitespace collapsed to single spaces, as the page shows text. */
export const collapse = (text: string): string => text.replaceAll(/\s+/g, " ");

/**
 * The body of a command application `\name{body}` (`source` is its bytes): the
 * range inside its first braces, or null when it has no braced body.
 */
export const bodyOf = (source: Uint8Array): ByteRange | null => {
  const open = source.indexOf(0x7B);
  if (open === -1 || source.at(-1) !== 0x7D) return null;
  return { start: open + 1, end: source.length - 1 };
};

/** Cut `source[body]` at `atoms` (byte ranges into `source`, in order, inside the body). */
export const segment = (source: Uint8Array, body: ByteRange, atoms: readonly ByteRange[]): Segments | null => {
  const gaps: string[] = [];
  let at = body.start;
  for (const atom of atoms) {
    if (atom.start < at || atom.end > body.end) return null;
    gaps.push(decoder.decode(source.subarray(at, atom.start)));
    at = atom.end;
  }
  gaps.push(decoder.decode(source.subarray(at, body.end)));
  return { gaps, atoms: atoms.map((a) => decoder.decode(source.subarray(a.start, a.end))) };
};

/**
 * Whether every source gap reads as the page shows it. Whitespace at the very
 * start of the first gap and the very end of the last never shows (it sits
 * against the braces), so it is not compared: `\li{\n  \strong{x}: y\n}`
 * renders as `<li><strong>x</strong>: y</li>`.
 */
export const gapsAgree = (gaps: readonly string[], shown: readonly string[]): boolean => {
  if (gaps.length !== shown.length) return false;
  const last = gaps.length - 1;
  const edge = (text: string, i: number): string => {
    let t = collapse(text);
    if (i === 0) t = t.trimStart();
    if (i === last) t = t.trimEnd();
    return t;
  };
  return gaps.every((gap, i) => edge(gap, i) === edge(shown[i]!, i));
};

/** Characters the editor does not write into prose yet: they would start markup. */
const MARKUP = /[\\{}%#[\]]/;

export const textProblem = (text: string): string | null => {
  const found = MARKUP.exec(text);
  return found === null ? null : `“${found[0]}” would start markup, which this editor does not write yet`;
};

/**
 * The source for gap text `shown`, reusing the old gap's bytes when the text
 * did not change, and otherwise its leading and trailing whitespace (so a line
 * break before or after it stays).
 */
const rewriteGap = (old: string, before: string, shown: string, edge: { first: boolean; last: boolean }): string => {
  if (collapse(shown) === collapse(before)) return old;
  const lead = /^\s*/.exec(old)?.[0] ?? "";
  const trail = /\s*$/.exec(old)?.[0] ?? "";
  const inner = collapse(shown).trim();
  // Whitespace against the braces never shows, so the first gap keeps its
  // lead and the last its trail whatever the text does at those ends.
  const keepLead = edge.first || /^\s/.test(shown);
  const keepTrail = edge.last || /\s$/.test(shown);
  if (inner === "") return keepLead || keepTrail ? (lead || trail || (edge.first || edge.last ? "" : " ")) : "";
  return `${keepLead ? (lead || (edge.first ? "" : " ")) : ""}${inner}${keepTrail ? (trail || (edge.last ? "" : " ")) : ""}`;
};

export type BodyEdit =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: false; readonly reason: string };

/**
 * The new body after an edit on the page: `before` is the gap texts as the
 * page showed them when editing began, `after` the gap texts now and `kept`
 * which atoms are still there (one may have been deleted, taking its source
 * with it). Two neighbouring gaps whose atom was deleted are joined.
 */
export const editedBody = (
  segments: Segments, before: readonly string[], after: readonly string[], kept: readonly boolean[],
): BodyEdit => {
  for (const text of after) {
    const problem = textProblem(text);
    if (problem !== null) return { ok: false, reason: problem };
  }
  // The page's gaps after deleting atoms are the old gaps merged across them.
  let body = "";
  let pageGap = 0;
  let pending = "";
  let pendingBefore = "";
  for (let i = 0; i < segments.gaps.length; i += 1) {
    pending += segments.gaps[i]!;
    pendingBefore += before[i] ?? "";
    if (i < segments.atoms.length && !kept[i]) continue;
    const edge = { first: pageGap === 0, last: i === segments.gaps.length - 1 };
    body += rewriteGap(pending, pendingBefore, after[pageGap] ?? "", edge);
    if (i < segments.atoms.length) body += segments.atoms[i]!;
    pageGap += 1;
    pending = "";
    pendingBefore = "";
  }
  return { ok: true, body };
};

/** The smallest replacement turning `before` into `after`, in bytes: their common prefix and suffix left alone. */
export const smallestSplice = (before: string, after: string): { readonly start: number; readonly end: number; readonly text: string } | null => {
  if (before === after) return null;
  const a = encoder.encode(before);
  const b = encoder.encode(after);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  // Keep the cut on character boundaries: a UTF-8 continuation byte is 10xxxxxx.
  while (prefix > 0 && (a[prefix]! & 0xC0) === 0x80) prefix -= 1;
  while (suffix > 0 && (a[a.length - suffix]! & 0xC0) === 0x80) suffix -= 1;
  return { start: prefix, end: a.length - suffix, text: decoder.decode(b.subarray(prefix, b.length - suffix)) };
};
