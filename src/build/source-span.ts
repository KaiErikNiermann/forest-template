/**
 * source-span.ts — source spans as the page carries them, and edits made
 * through them.
 *
 * The forester compiler records, for every element and formula it emits, the
 * byte range of the author's source that produced it (`fr:src` in the XML,
 * `data-src` on the page): `<file>:<start>-<end>`, the file relative to the
 * forest root, `end` exclusive. A node a macro body made carries the range of
 * the macro *call*. So writing an edit back is replacing that byte range.
 *
 * Pure and environment-neutral (no Node APIs): the dev server applies edits
 * with it and the dev editor in the browser keeps its spans current with it.
 */

import { matchBrace } from "@forester/core";
import { canonicalTokens, type CanonicalToken } from "./tex-canonical";

export interface SourceSpan {
  /** Path relative to the forest root, e.g. `trees/0008.tree`. */
  readonly file: string;
  /** Byte offsets into the file; `end` is exclusive. */
  readonly start: number;
  readonly end: number;
}

const RANGE_RE = /^(\d+)-(\d+)$/;

/** `trees/0008.tree:57-63` → span. The file may contain a colon, so split at the last one. */
export const parseSourceSpan = (text: string): SourceSpan | null => {
  const colon = text.lastIndexOf(":");
  if (colon <= 0) return null;
  const range = RANGE_RE.exec(text.slice(colon + 1));
  if (range === null) return null;
  const start = Number(range[1]);
  const end = Number(range[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return null;
  return { file: text.slice(0, colon), start, end };
};

export const formatSourceSpan = (span: SourceSpan): string => `${span.file}:${span.start}-${span.end}`;

/**
 * A file the dev server will edit: a `.tree` under `trees/`, named by a plain
 * relative path. Rejects anything that could step outside (`..`, an absolute
 * path, a backslash) before the server even resolves it.
 */
export const isEditableSourceFile = (file: string): boolean =>
  /^trees\/(?:[\w.-]+\/)*[\w.-]+\.tree$/.test(file)
  && !file.split("/").some((segment) => segment === "." || segment === "..");

/** One applied edit: bytes `[start, oldEnd)` of `file` became `[start, newEnd)`. */
export interface SpanEdit {
  readonly file: string;
  readonly start: number;
  readonly oldEnd: number;
  readonly newEnd: number;
}

/**
 * Where `span` is after `edit`, or `null` when the edit rewrote part of it
 * without covering it whole — its text is no longer the text it named.
 */
export const shiftSpan = (span: SourceSpan, edit: SpanEdit): SourceSpan | null => {
  if (span.file !== edit.file || span.end <= edit.start) return span;
  const delta = edit.newEnd - edit.oldEnd;
  if (span.start >= edit.oldEnd) return { ...span, start: span.start + delta, end: span.end + delta };
  if (span.start <= edit.start && span.end >= edit.oldEnd) return { ...span, end: span.end + delta };
  return null;
};

export type SpliceResult =
  | { readonly ok: true; readonly source: Uint8Array; readonly edit: SpanEdit }
  | { readonly ok: false; readonly reason: "out-of-range" | "stale"; readonly current?: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

/**
 * Replace the bytes `span` names with `replacement`, but only if they still
 * read `expected`: the page was built from an older file, and an edit made
 * since (in the editor, or by an earlier write from the page) has moved or
 * changed the text, so writing blind would corrupt something else.
 */
export const spliceSource = (
  source: Uint8Array,
  span: SourceSpan,
  expected: string,
  replacement: string,
): SpliceResult => {
  if (span.end > source.length) return { ok: false, reason: "out-of-range" };
  const current = decoder.decode(source.subarray(span.start, span.end));
  if (current !== expected) return { ok: false, reason: "stale", current };
  const inserted = encoder.encode(replacement);
  const out = new Uint8Array(source.length - (span.end - span.start) + inserted.length);
  out.set(source.subarray(0, span.start), 0);
  out.set(inserted, span.start);
  out.set(source.subarray(span.end), span.start + inserted.length);
  return {
    ok: true,
    source: out,
    edit: { file: span.file, start: span.start, oldEnd: span.end, newEnd: span.start + inserted.length },
  };
};

/** `##{\n  x^2\n}` → its parts, so an edit can keep the delimiters and the layout round the body. */
export interface MathSource {
  readonly open: "#{" | "##{";
  /** Whitespace between the opening brace and the TeX, kept as written. */
  readonly lead: string;
  readonly body: string;
  /** Whitespace between the TeX and the closing brace. */
  readonly trail: string;
}

/**
 * A formula's source text split into delimiters and TeX, or `null` when the
 * text is not one literal formula (a macro call that produced math, say).
 */
export const parseMathSource = (text: string): MathSource | null => {
  const open = text.startsWith("##{") ? "##{" : (text.startsWith("#{") ? "#{" : null);
  if (open === null) return null;
  const close = matchBrace(text, open.length - 1);
  if (close === null) return null;
  if (close !== text.length - 1) return null;
  const inner = text.slice(open.length, -1);
  const lead = /^\s*/.exec(inner)?.[0] ?? "";
  const trail = inner.length > lead.length ? (/\s*$/.exec(inner)?.[0] ?? "") : "";
  return { open, lead, body: inner.slice(lead.length, inner.length - trail.length), trail };
};

export const formatMathSource = (math: MathSource, body: string): string =>
  `${math.open}${math.lead}${body}${math.trail}}`;

/**
 * Why `tex` cannot go inside forester's `#{…}`, or `null` when it can. Forester
 * lexes math before any expansion, so some ordinary TeX is not writable there.
 */
export const mathSourceProblem = (tex: string): string | null => {
  // `!` after a command is the raw-group marker (`\cmd!{…}`), a parse error.
  if (tex.includes(String.raw`\!`)) return String.raw`\! (negative thin space) cannot be written in forester math; use \mkern-3mu`;
  if (tex.includes(String.raw`\placeholder`)) return "the formula still has an empty placeholder";
  // An unescaped % starts a comment and would swallow the rest of the line.
  if (/(^|[^\\])%/.test(tex)) return "an unescaped % would start a comment";
  let depth = 0;
  for (let i = 0; i < tex.length; i += 1) {
    if (tex[i] === "\\") { i += 1; continue; }
    if (tex[i] === "{") depth += 1;
    else if (tex[i] === "}" && (depth -= 1) < 0) return "unbalanced braces";
  }
  return depth === 0 ? null : "unbalanced braces";
};

/** A TeX token with the whitespace written before it in its source. */
export interface TexToken {
  readonly lead: string;
  readonly text: string;
}

// A control word, a control symbol, or one character; whitespace is gathered
// into the next token's `lead`.
const TEX_TOKEN_RE = /(\s*)(\\[A-Za-z]+|\\.|[^\s])/gsu;

export const texTokens = (tex: string): { readonly tokens: readonly TexToken[]; readonly tail: string } => {
  const tokens: TexToken[] = [];
  let end = 0;
  for (const m of tex.matchAll(TEX_TOKEN_RE)) {
    tokens.push({ lead: m[1] ?? "", text: m[2] ?? "" });
    end = (m.index ?? 0) + m[0].length;
  }
  return { tokens, tail: tex.slice(end) };
};

/** Past this many token pairs the merge gives up and takes the new text whole. */
const MERGE_LIMIT = 4_000_000;

/**
 * `edited` written back over `original` keeping the author's text wherever the
 * edit did not reach: tokens the two share (by a longest-common-subsequence
 * diff, whitespace ignored) are copied from `original` with their spacing, and
 * only tokens the edit added come from `edited`.
 *
 * An editor that re-serialises the whole formula (MathLive writes
 * `\int_0^1 f(x)\,dx = \frac{1}{2}` back as `\int_0^1f(x)\,dx=\frac{1}{2}`)
 * would otherwise rewrite every formula it touches.
 *
 * It also respells on its own: `\R^n` comes back as `\R^{n}`, `x^{3}` as
 * `x^3`, `\mathcal R` as `\mathcal{R}`, `x'` as `x^{\prime}`. Tokens are
 * compared in the canonical spelling of tex-canonical.ts, so those count as
 * equal and keep the author's spelling. When the braces of the result do not
 * pair up, the edited text is returned whole.
 */
export const mergeTexEdit = (original: string, edited: string): string => {
  const source = texTokens(original);
  const a = canonicalTokens(source.tokens);
  const b = canonicalTokens(texTokens(edited).tokens);
  const n = a.length;
  const m = b.length;
  if (n * m > MERGE_LIMIT) return edited;
  const lcs = lcsTable(a, b);

  const out = new MergeWriter();
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i]!.key === b[j]!.key) {
      out.kept(a[i]!, b[j]!);
      i += 1;
      j += 1;
    } else if (i < n && (j === m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      // Deletions go first on a tie, so a replacement finds the spacing of what it replaces.
      out.removed(a[i]!);
      i += 1;
    } else {
      out.added(b[j]!);
      j += 1;
    }
  }
  const text = out.text();
  return balanced(text) ? text + source.tail : edited;
};

/** `lcs[i][j]`: the length of the longest common subsequence of `a[i..]` and `b[j..]`, by key. */
const lcsTable = (a: readonly CanonicalToken[], b: readonly CanonicalToken[]): readonly Uint32Array[] => {
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i]![j] = a[i]!.key === b[j]!.key
        ? lcs[i + 1]![j + 1]! + 1
        : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  return lcs;
};

interface Piece { lead: string; raw: string }

/**
 * What a merge writes, token by token. A virtual brace (one the author did not
 * write) writes nothing, unless the edit reached inside its group and wrote
 * it with braces: then the group needs them too.
 */
class MergeWriter {
  private readonly pieces: Piece[] = [];
  private readonly groups: { readonly at: number; readonly bare: boolean; dirty: boolean }[] = [];
  /** The spacing of a token the edit removed, for the token put in its place. */
  private freed: string | null = null;

  /** A token both sides have: the author's text, braces and all. */
  kept(token: CanonicalToken, edited: CanonicalToken): void {
    this.pieces.push({ lead: token.lead, raw: token.raw });
    if (token.raw !== "") this.freed = null;
    else if (token.key === "{") this.groups.push({ at: this.pieces.length - 1, bare: edited.raw === "", dirty: false });
    else if (token.key === "}") this.close(this.groups.pop());
  }

  removed(token: CanonicalToken): void {
    if (token.raw === "") return;
    this.freed ??= token.lead;
    this.touch();
  }

  added(token: CanonicalToken): void {
    this.pieces.push({ lead: this.freed ?? token.lead, raw: token.raw });
    if (token.raw === "") return;
    this.freed = null;
    this.touch();
  }

  text(): string {
    let out = "";
    for (const { lead, raw } of this.pieces) {
      // A control word swallows a following letter: keep them apart.
      const needsSpace = lead === "" && /\\[A-Za-z]+$/.test(out) && /^[A-Za-z]/.test(raw);
      out += (needsSpace ? " " : lead) + raw;
    }
    return out;
  }

  private touch(): void {
    for (const group of this.groups) group.dirty = true;
  }

  /** An edited group needs braces unless the edit itself wrote it bare. */
  private close(group: { readonly at: number; readonly bare: boolean; readonly dirty: boolean } | undefined): void {
    if (group?.dirty !== true || group.bare) return;
    this.pieces[group.at]!.raw = "{";
    this.pieces.at(-1)!.raw = "}";
    // No space right inside the new brace.
    const first = this.pieces.slice(group.at + 1).find((piece) => piece.raw !== "");
    if (first !== undefined) first.lead = "";
  }
}

/** Whether the braces of `tex` pair up, a backslash escaping the character after it. */
const balanced = (tex: string): boolean => {
  let depth = 0;
  for (let i = 0; i < tex.length; i += 1) {
    if (tex[i] === "\\") i += 1;
    else if (tex[i] === "{") depth += 1;
    else if (tex[i] === "}" && (depth -= 1) < 0) return false;
  }
  return depth === 0;
};
