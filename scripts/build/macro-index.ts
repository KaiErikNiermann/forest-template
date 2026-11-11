/**
 * macro-index.ts — detect handrolled LaTeX where a forester macro already exists.
 *
 * MIRRORS the extension's parser at `vscode-forester/src/language/macro-index.ts` — the
 * spec is FROZEN and a golden fixture (macro-index.test.ts here + macro-index.test.ts
 * there) asserts both produce identical JSON. Change one, change both.
 *
 * Why this exists: `trees/base-macros.tree` defines `\def\N{\notation{<addr>}{\mathbb{N}}}`,
 * but nothing stops an author typing `#{\mathbb{N}}`. The glyph is identical, so the
 * mistake is invisible — except that the `\notation` hover popover silently does not
 * appear. Inverting the macro table turns "did you mean the macro?" into a lookup.
 *
 * Scope, deliberately narrow (see the plan):
 *   - ZERO-ARITY macros only. An argument macro's expansion has holes
 *     (`\polyring[ring][var]` → `\ring[\var]`), which needs unification, not substring
 *     matching.
 *   - `#{…}` / `##{…}` math spans only. Inside a raw `!{…}` group forester expands
 *     NOTHING, so only macros carrying a `\providecommand` LaTeX shim work there and
 *     the handrolled spelling is the correct one. (The extension gets this for free:
 *     ForesterDocumentValidator already drops diagnostics inside raw groups and
 *     \startverb…\stopverb.)
 *
 * A hit is a CANDIDATE, not a verdict. Semantic macros have generic expansions —
 * `\like` is `\mathcal{L}`, but `\mathcal{L}` is just as likely to be a first-order
 * language or a space of linear maps. Hence the pragma below, and hence the check
 * ships advisory rather than as a build gate.
 */

import { matchBrace, notationAddr, parseDefs, stripComments, unwrap } from "./macros";

/** An expansion worth flagging must be a real command, not `'` or `\,`. */
const MIN_EXPANSION_LENGTH = 6;

/** `% macro-check: allow \mathbb{R}` — file-scoped, one expansion (or macro name) each. */
const PRAGMA_RE = /^\s*%\s*macro-check:\s*allow\s+(\S+)\s*$/;

export interface MacroEntry {
  /** Macro name without the backslash, e.g. `N`. */
  readonly macro: string;
  /**
   * Other macros sharing this expansion, e.g. `\E` and `\EX` are both `\mathbb{E}`.
   * A hit on an ambiguous key names them all rather than guessing.
   */
  readonly alternatives: readonly string[];
  /** The expansion as written in base-macros, e.g. `\mathbb{N}`. */
  readonly expansion: string;
  /** The `\notation` address, when the macro is a documented symbol. */
  readonly notation: string | null;
}

/** Keyed by whitespace-stripped expansion. */
export type MacroIndex = ReadonlyMap<string, MacroEntry>;

export interface Handroll {
  /** 0-based offset of the match within the source. */
  readonly startOffset: number;
  /** Exclusive end offset — with startOffset, the range a quick-fix replaces. */
  readonly endOffset: number;
  readonly macro: string;
  /** Equally valid macros for the same expansion; non-empty means "do not auto-fix". */
  readonly alternatives: readonly string[];
  readonly expansion: string;
  readonly notation: string | null;
}

/**
 * Whitespace mostly carries no meaning here, so strip it — but a CONTROL SYMBOL whose
 * payload IS whitespace (`\ `, the control space) must survive, or it merges with the
 * command after it. `\def\neq{#{\ \mathrlap{\,/}{=}\ }}` would otherwise key on
 * `\\mathrlap…`: a line break followed by a garbage csname. Control symbols are parked
 * parked as a numeric escape across the strip and restored afterwards.
 */
function norm(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i] ?? "";
    if (ch === "\\" && i + 1 < s.length && !/[A-Za-z]/.test(s[i + 1] ?? "")) {
      out += ch + s[i + 1]; // control symbol — its payload may BE the whitespace
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) continue;
    out += ch;
  }
  return out;
}

/**
 * Invert `base-macros.tree`: expansion → the macro that stands for it. Zero-arity
 * definitions with a distinctive body only; the first definition wins, so an earlier
 * macro is never shadowed by a later synonym.
 */
export function buildInverseIndex(baseMacrosSrc: string): MacroIndex {
  const index = new Map<string, MacroEntry & { alternatives: string[] }>();
  // Comments first: a commented-out `\def` is documentation, not a definition.
  for (const def of parseDefs(stripComments(baseMacrosSrc))) {
    if (def.args.length > 0) continue;
    const expansion = unwrap(def.body);
    if (!expansion.includes("\\")) continue;
    const key = norm(expansion);
    if (key.length < MIN_EXPANSION_LENGTH) continue;
    const seen = index.get(key);
    if (seen) {
      if (seen.macro !== def.name) seen.alternatives.push(def.name);
      continue;
    }
    index.set(key, {
      macro: def.name,
      expansion,
      notation: notationAddr(def.body),
      alternatives: [],
    });
  }
  return index;
}

/** Half-open [start, end) source ranges the scan must not look inside. */
interface Span {
  readonly start: number;
  readonly end: number;
}

/**
 * Raw groups (`!{…}`) and verbatim blocks, where forester expands nothing and the
 * handrolled spelling is correct. Mirrors the extension's ForesterDocumentValidator.
 */
function excludedSpans(src: string): readonly Span[] {
  const spans: Span[] = [];
  for (const m of src.matchAll(/!\{/g)) {
    const open = m.index + m[0].length - 1;
    try {
      spans.push({ start: m.index, end: matchBrace(src, open) + 1 });
    } catch {
      /* unbalanced — ignore */
    }
  }
  for (const m of src.matchAll(/\\startverb/g)) {
    const end = src.indexOf(String.raw`\stopverb`, m.index);
    spans.push({ start: m.index, end: end === -1 ? src.length : end + String.raw`\stopverb`.length });
  }
  return spans;
}

/** True when `%` opens a comment before `offset` on the same line (escaped `\%` does not). */
function onCommentLine(src: string, offset: number): boolean {
  const lineStart = src.lastIndexOf("\n", offset - 1) + 1;
  for (let i = lineStart; i < offset; i += 1) {
    if (src[i] === "\\") {
      i += 1;
      continue;
    }
    if (src[i] === "%") return true;
  }
  return false;
}

/** Expansions (or macro names) this file has explicitly excused. */
export function allowedByPragma(src: string): ReadonlySet<string> {
  const allowed = new Set<string>();
  for (const line of src.split("\n")) {
    const m = PRAGMA_RE.exec(line);
    if (m?.[1]) allowed.add(norm(m[1]));
  }
  return allowed;
}

/**
 * Every math span in `treeSrc` that spells out an indexed expansion. One hit per
 * (span, macro) pair — a span with three stray `\mathbb{N}`s is one thing to edit.
 */
export function findHandrolls(treeSrc: string, index: MacroIndex): readonly Handroll[] {
  const allowed = allowedByPragma(treeSrc);
  const excluded = excludedSpans(treeSrc);
  const hits: Handroll[] = [];

  const spanRe = /##?\{/g;
  for (let m = spanRe.exec(treeSrc); m !== null; m = spanRe.exec(treeSrc)) {
    if (excluded.some((sp) => m.index >= sp.start && m.index < sp.end)) continue;
    if (onCommentLine(treeSrc, m.index)) continue;
    const open = m.index + m[0].length - 1;
    let close: number;
    try {
      close = matchBrace(treeSrc, open);
    } catch {
      continue;
    }
    const body = treeSrc.slice(open + 1, close);

    for (const [key, entry] of index) {
      if (allowed.has(key) || allowed.has(norm(`\\${entry.macro}`))) continue;
      // Locate each occurrence in the ORIGINAL text: normalisation drops the
      // whitespace the offsets are measured in, so scan the raw body directly.
      let at = body.indexOf(entry.expansion);
      while (at !== -1) {
        hits.push({
          startOffset: open + 1 + at,
          endOffset: open + 1 + at + entry.expansion.length,
          macro: entry.macro,
          alternatives: entry.alternatives,
          expansion: entry.expansion,
          notation: entry.notation,
        });
        at = body.indexOf(entry.expansion, at + entry.expansion.length);
      }
    }
    spanRe.lastIndex = close;
  }
  return hits.sort((a, b) => a.startOffset - b.startOffset);
}

/** 1-based line containing `offset` — for report output, not part of the frozen spec. */
export function lineOf(src: string, offset: number): number {
  return src.slice(0, offset).split("\n").length;
}
