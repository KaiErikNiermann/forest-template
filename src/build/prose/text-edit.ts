/**
 * Editing the text of a paragraph (or list item, table cell) in place,
 * written back to its source: the pure half of src/dev/source-edit/text.ts.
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
 * Source text as the page shows it. `\%` is the one escape forester has in prose
 * (it lexes to a literal `%`); `\{`, `\#` and the like render with their backslash,
 * and balanced `{…}`, `[…]`, `(…)` and a lone `#` render as written.
 */
export const shownOf = (source: string): string => source.replaceAll(String.raw`\%`, "%");

/** Typed text as source: `%` would start a comment, so it is written `\%`. */
export const encodeShown = (shown: string): string => shown.replaceAll("%", String.raw`\%`);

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
    let t = collapse(shownOf(text));
    if (i === 0) t = t.trimStart();
    if (i === last) t = t.trimEnd();
    return t;
  };
  return gaps.every((gap, i) => edge(gap, i) === edge(shown[i]!, i));
};

const CLOSERS: Readonly<Record<string, string>> = { "{": "}", "[": "]", "(": ")" };

/**
 * Why typed text cannot be written as prose, or null. `texts` are the paragraph's text
 * runs in order (between its inline elements), checked together because a bracket may
 * open in one and close in another. A backslash would start a command (insert markup
 * with the \\ menu instead), `#` before `{`, `#` or a name would start math or a
 * parameter, and brackets must balance or the paragraph no longer parses.
 */
export const textProblem = (texts: readonly string[] | string): string | null => {
  const text = typeof texts === "string" ? texts : texts.join("");
  if (text.includes("\\")) return String.raw`a backslash would start a command: insert markup with the \ menu`;
  if (/#[{#A-Za-z0-9-]/.test(text)) return "“#” before a brace or a name would start math or a parameter";
  const open: string[] = [];
  for (const ch of text) {
    if (ch in CLOSERS) open.push(CLOSERS[ch]!);
    else if ((ch === "}" || ch === "]" || ch === ")") && open.pop() !== ch) return `an unmatched “${ch}”: brackets must balance`;
  }
  return open.length === 0 ? null : `an unclosed bracket: “${open.at(-1)!}” is missing`;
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
  const inner = encodeShown(collapse(shown).trim());
  // Whitespace against the braces never shows, so the first gap keeps its
  // lead and the last its trail whatever the text does at those ends.
  const keepLead = edge.first || /^\s/.test(shown);
  const keepTrail = edge.last || /\s$/.test(shown);
  if (inner === "") return keepLead || keepTrail ? (lead || trail || (edge.first || edge.last ? "" : " ")) : "";
  return `${keepLead ? (lead || (edge.first ? "" : " ")) : ""}${inner}${keepTrail ? (trail || (edge.last ? "" : " ")) : ""}`;
};

export type BodyEdit =
  /** `atomAt`: where each atom's source starts in `body` (UTF-16 offset), -1 for one deleted. */
  | { readonly ok: true; readonly body: string; readonly atomAt: readonly number[] }
  | { readonly ok: false; readonly reason: string };

/**
 * The new body after an edit on the page: `before` is the gap texts as the
 * page showed them when editing began, `after` the gap texts now and `kept`
 * which atoms are still there (one may have been deleted, taking its source
 * with it). Two neighbouring gaps whose atom was deleted are joined.
 */
export const editedBody = (
  segments: Segments, before: readonly string[], after: readonly string[], kept: readonly boolean[],
  /** Per atom, whether it is a block (a nested list): white space against it never shows, as against the braces. */
  blocks: readonly boolean[] = [],
): BodyEdit => {
  const problem = textProblem(after);
  if (problem !== null) return { ok: false, reason: problem };
  // The page's gaps after deleting atoms are the old gaps merged across them.
  let body = "";
  let pageGap = 0;
  let pending = "";
  let pendingBefore = "";
  const atomAt = segments.atoms.map(() => -1);
  for (let i = 0; i < segments.gaps.length; i += 1) {
    pending += segments.gaps[i]!;
    pendingBefore += before[i] ?? "";
    if (i < segments.atoms.length && !kept[i]) continue;
    const edge = { first: pageGap === 0 || blocks[i - 1] === true, last: i === segments.gaps.length - 1 || blocks[i] === true };
    body += rewriteGap(pending, pendingBefore, after[pageGap] ?? "", edge);
    if (i < segments.atoms.length) { atomAt[i] = body.length; body += segments.atoms[i]!; }
    pageGap += 1;
    pending = "";
    pendingBefore = "";
  }
  return { ok: true, body, atomAt };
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

/** Bytes of the old text kept on each side of a write's splice, which the write then checks. */
export const WRITE_CONTEXT_BYTES = 8;

/**
 * The splice a write sends: `smallestSplice(before, after)` widened by up to
 * `WRITE_CONTEXT_BYTES` of `before` on each side, on character boundaries. A
 * write checks that its target reads what it expects; a pure insertion would
 * expect nothing and land wherever its offset now points, inside other text if
 * the file had shifted. With context, a shifted target is refused.
 */
export const writeSplice = (before: string, after: string): { readonly start: number; readonly end: number; readonly text: string; readonly expected: string } | null => {
  const tight = smallestSplice(before, after);
  if (tight === null) return null;
  const bytes = encoder.encode(before);
  let start = Math.max(0, tight.start - WRITE_CONTEXT_BYTES);
  let end = Math.min(bytes.length, tight.end + WRITE_CONTEXT_BYTES);
  while (start > 0 && (bytes[start]! & 0xC0) === 0x80) start -= 1;
  while (end < bytes.length && (bytes[end]! & 0xC0) === 0x80) end += 1;
  const text = decoder.decode(bytes.subarray(start, tight.start)) + tight.text + decoder.decode(bytes.subarray(tight.end, end));
  return { start, end, text, expected: decoder.decode(bytes.subarray(start, end)) };
};

/** `file` with bytes `start`–`end` replaced by `text` (what the server's write would leave). */
export const spliceText = (file: string, s: { readonly start: number; readonly end: number; readonly text: string }): string => {
  const bytes = encoder.encode(file);
  return decoder.decode(bytes.subarray(0, s.start)) + s.text + decoder.decode(bytes.subarray(s.end));
};

/**
 * An edit of an element whose file changed elsewhere, placed again: where
 * `before` (the element's whole source as the page last knew it) now stands
 * in `file`, the write that turns it into `after` there, in bytes of `file`.
 * Null when `before` is gone or stands more than once, since the edit then
 * has no place it can be known to belong; also when nothing would change.
 */
export const replant = (file: string, before: string, after: string): { readonly start: number; readonly end: number; readonly text: string; readonly expected: string } | null => {
  const at = file.indexOf(before);
  if (before === "" || at === -1 || file.includes(before, at + 1)) return null;
  const splice = writeSplice(before, after);
  if (splice === null) return null;
  const offset = encoder.encode(file.slice(0, at)).length;
  return { ...splice, start: offset + splice.start, end: offset + splice.end };
};
