/*
 * Forester's diagnostics read as places in tree files (TASK-1.25.1), for the
 * page to pin each to the block it comes from (build-pins.ts).
 *
 * A failed forester stage's detail (src/build/exec.ts) holds blocks like
 *
 *   ￫ error[parse_error]
 *   ￭ trees/0007.tree
 *   15 |     Ip) = \top
 *        ^ syntax error, unexpected ")"
 *
 * A block names a file (the `￭` line ending in .tree), a line (`N |`) and, under
 * it, a caret at the column. Notices (`info`) are not errors and are skipped; a
 * block with no file or no line is kept for the panel only (no place).
 */

import { diffLines } from "diff";
import { findRawGroupSpans, findVerbatimSpans, isInSpans, matchBrace, rawGroupEnd } from "@forester/core";

export interface Diagnostic {
  /** `error[parse_error]` → "error". */
  readonly kind: string;
  /** `error[parse_error]` → "parse_error". */
  readonly code: string;
  /** The tree file as forester printed it (relative or absolute). */
  readonly file: string;
  /** 1-based line. */
  readonly line: number;
  /** 0-based column in characters, 0 when no caret was printed. */
  readonly column: number;
  /** What went wrong, in one or a few lines. */
  readonly message: string;
}

const HEAD = /^\s*￫ (\w+)\[([^\]]*)\]/;
const FILE = /^\s*￭ (\S+\.tree)\s*$/;
const SOURCE = /^(\s*(\d+) \| )/;
const CARET = /^(\s*)\^\s?(.*)$/;
const NOTE = /^\s*￭ (.*)$/;

const parseBlock = (block: string): Diagnostic | null => {
  const lines = block.split("\n");
  const head = HEAD.exec(lines[0] ?? "");
  if (head === null || head[1] === "info") return null;
  let file: string | null = null;
  let line: number | null = null;
  let column = 0;
  let prefix = 0;
  const notes: string[] = [];
  for (const text of lines.slice(1)) {
    const f = FILE.exec(text);
    if (f !== null) { file ??= f[1]!; continue; }
    const s = SOURCE.exec(text);
    if (s !== null && line === null) { line = Number(s[2]); prefix = s[1]!.length; continue; }
    const c = CARET.exec(text);
    if (c !== null && line !== null) {
      column = Math.max(0, c[1]!.length - prefix);
      if (c[2] !== "") notes.push(c[2]!.trim());
      continue;
    }
    const n = NOTE.exec(text);
    if (n !== null) notes.push(n[1]!.trim());
  }
  if (file === null || line === null) return null;
  return { kind: head[1]!, code: head[2]!, file, line, column, message: notes.join(" ") || head[2]! };
};

/** The placed diagnostics in a stage's failure detail, in order. */
export const diagnosticsIn = (detail: string): readonly Diagnostic[] =>
  detail.split(/\n(?=\s*￫ )/).map(parseBlock).filter((d): d is Diagnostic => d !== null);

/** Whether `printed` (as forester printed it) names `pageFile` (as the page's spans name it, `trees/x.tree`). */
export const sameFile = (printed: string, pageFile: string): boolean =>
  printed === pageFile || printed.endsWith(`/${pageFile}`);

/** The UTF-8 byte offset of `line`:`column` in `text` (spans count bytes), or null past its end. */
export const byteOffsetOf = (text: string, line: number, column: number): number | null => {
  const lines = text.split("\n");
  if (line < 1 || line > lines.length) return null;
  let chars = 0;
  for (let i = 0; i < line - 1; i += 1) chars += lines[i]!.length + 1;
  chars += Math.min(column, lines[line - 1]!.length);
  return new TextEncoder().encode(text.slice(0, chars)).length;
};

/** How many leading characters `a` and `b` share. */
const sharedPrefix = (a: string, b: string): number => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return n;
};

/** Of `removed`, the line most like `target` (sharing at least 3 leading characters), the nearest `at` on a tie. */
const mostLike = (removed: readonly { readonly line: number; readonly text: string }[], target: string, at: number): number | null => {
  let best: { line: number; shared: number } | null = null;
  for (const r of removed) {
    const shared = sharedPrefix(r.text, target);
    if (shared < 3) continue;
    const nearer = best !== null && shared === best.shared && Math.abs(r.line - at) < Math.abs(best.line - at);
    if (best === null || shared > best.shared || nearer) best = { line: r.line, shared };
  }
  return best?.line ?? null;
};

/**
 * The line of `before` that line `line` of `after` comes from. An unchanged line maps by the diff. A changed
 * or added line maps to the removed line most like it (the longest shared start, ignoring indentation; the
 * nearest on a tie), since a line diff pairs lines ambiguously (a blank line between an added paragraph and
 * the edited one splits one change in two); with no removed line sharing at least 3 characters, to where it
 * was put in. The page's spans are `before`'s (the file it was built from); an error is reported in `after`.
 */
export const lineBefore = (before: string, after: string, line: number): number => {
  const target = (after.split("\n")[line - 1] ?? "").trimStart();
  const removed: { readonly line: number; readonly text: string }[] = [];
  let old = 1;
  let now = 1;
  let insertedAt: number | null = null;
  for (const change of diffLines(before, after)) {
    const count = change.count;
    if (change.removed) {
      for (const [i, text] of change.value.split("\n").slice(0, count).entries()) { removed.push({ line: old + i, text: text.trimStart() }); }
      old += count;
      continue;
    }
    if (change.added) {
      if (insertedAt === null && line >= now && line < now + count) insertedAt = old;
      now += count;
      continue;
    }
    if (insertedAt === null && line >= now && line < now + count) return old + (line - now);
    old += count;
    now += count;
  }
  const at = insertedAt ?? Math.max(1, old - 1);
  return mostLike(removed, target, at) ?? at;
};

/** A TeX error in a failed LaTeX run (a figure): the `! …` message and the `l.N …` line TeX shows it on. */
export interface TexError {
  readonly message: string;
  /** The source as TeX shows it up to (and sometimes past) the error, maybe cut at the start with `...`. */
  readonly context: string;
}

/** The TeX errors in a stage's detail: each `! message` with the `l.N context` line after it. */
export const texErrorsIn = (detail: string): readonly TexError[] => {
  const lines = detail.split("\n").map((l) => l.replace(/^\t/, ""));
  const found: TexError[] = [];
  for (const [i, line] of lines.entries()) {
    const bang = /^! (.+)$/.exec(line);
    if (bang === null) continue;
    const at = lines.slice(i + 1, i + 8).map((next) => /^l\.\d+ (.*)$/.exec(next)).find((m) => m !== null);
    if (at != null) found.push({ message: bang[1]!.trim(), context: at[1]!.replace(/^\.\.\./, "").trim() });
  }
  return found;
};

/** How many times `part` occurs in `text` (0, 1 or 2: more than one is all a caller needs to know). */
const occurrences = (text: string, part: string): number => {
  const first = text.indexOf(part);
  if (first === -1) return 0;
  return text.includes(part, first + 1) ? 2 : 1;
};

/**
 * The character offset in `text` of the longest piece of `context` (8 characters or more) that occurs there
 * exactly once, or null. TeX's context line holds the figure's source near the error, but also text of the
 * macro wrapping it (`{infrules}\inferrule{A}{\nosuchcmd B}\end`), so the whole line is rarely in the tree.
 */
export const locateContext = (text: string, context: string): number | null => {
  for (let length = context.length; length >= 8; length -= 1) {
    // The longest pieces found decide: one found once places it; found only more than once, it is ambiguous.
    let repeated = false;
    for (let start = 0; start + length <= context.length; start += 1) {
      const part = context.slice(start, start + length);
      if (part.trim().length < 8) continue;
      const count = occurrences(text, part);
      if (count === 1) return text.indexOf(part);
      repeated ||= count > 1;
    }
    if (repeated) return null;
  }
  return null;
};

/** The 1-based line of character offset `offset` in `text`. */
export const lineOfOffset = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;

/**
 * For forester's "unterminated" errors, which it reports at the end of the file: the character offset of the
 * group left open, or null when none is found (then nothing is pinned rather than the file's last block).
 * A raw group `!{` whose end is never found (forester-core's own scan, the compiler's rule), else the first
 * `{` outside verbatim spans that is never closed.
 */
/**
 * Whether forester reports this error at the end of the input, where a group was left open: an
 * "unterminated raw group", or `unexpected ""` (the empty token of the end, as forester 5.0 words an
 * unclosed brace).
 */
export const atEndOfInput = (message: string): boolean => /unterminated|end of (input|file)|unexpected ""/i.test(message);

export const unclosedOpener = (text: string, message: string): number | null => {
  if (!atEndOfInput(message)) return null;
  if (/raw group/i.test(message)) {
    // A `!{` inside a raw group that does close is its body, not an opener.
    const closed = findRawGroupSpans(text);
    for (let at = text.indexOf("!{"); at !== -1; at = text.indexOf("!{", at + 2)) {
      if (!isInSpans(closed, at) && rawGroupEnd(text, at) === null) return at;
    }
    return null;
  }
  const verbatim = findVerbatimSpans(text);
  for (let at = text.indexOf("{"); at !== -1; at = text.indexOf("{", at + 1)) {
    if (text[at - 1] === "\\" || isInSpans(verbatim, at)) continue;
    if (matchBrace(text, at) === null) return at;
  }
  return null;
};
