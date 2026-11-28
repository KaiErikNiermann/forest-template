/**
 * Scanning for `!{ … }` raw groups.
 *
 * Forester lexes the body of a raw group verbatim: '%' is not a comment,
 * brackets and parens do not group, '#{' does not open math. Braces are the one
 * exception, since one of them ends the group — so the body's must balance, and
 * a backslash and the character after it are consumed together, which is what
 * keeps LaTeX's `\{`, `\}` and `\\` from counting. This mirrors the compiler's
 * lexer (Lexer.mll, the `raw` rule); the two must agree on where a group ends.
 *
 * Shared by every host: the extension's Langium token builder, validator and
 * LanguageTool integration, and the notes forest's build scan (tree-scan.ts).
 */
export interface RawGroupSpan {
    startOffset: number;
    /** Exclusive — the offset just past the closing brace. */
    endOffset: number;
}
/**
 * Offset just past the `}` closing the raw group that opens at `offset`, or
 * null when `offset` does not start one or it is never closed.
 */
export declare function rawGroupEnd(text: string, offset: number): number | null;
/** Every raw group in `text`, outermost only (they cannot nest — a `!{` inside
 *  a raw group is already part of its opaque body). */
export declare function findRawGroupSpans(text: string): RawGroupSpan[];
/** True when `offset` falls inside one of `spans`. */
export declare function isInSpans(spans: readonly RawGroupSpan[], offset: number): boolean;
/**
 * Every span forester lexes verbatim: `!{ … }` raw groups, `\startverb … \stopverb`
 * heralds, and ``` fences.
 *
 * Nothing inside one is forester syntax. `\texfig!{ … }` takes a TeX body, so a
 * `\def\st{pick}` in there is TeX's `\def`, bound in TeX's namespace and passed
 * through by the compiler untouched — it defines no forester macro. Any scanner
 * that registers macros by walking raw text has to exclude these spans or it
 * indexes the wrong language: go-to-definition on a forest's own `\st` was
 * offering six TikZ-internal bindings from a figure alongside the real one.
 *
 * Highlighting is unaffected — this is about what the spans *mean*, not how they
 * look. The Langium side already gets this right for free, since RAW_GROUP and
 * VERBATIM_SPAN are single opaque terminals; this is for the regex scanners that
 * do not go through the parser.
 *
 * Spans are returned in source order and never overlap: an unterminated herald
 * or fence runs to end-of-input, which is what forester's own lexer does with it.
 */
export declare function findVerbatimSpans(text: string): RawGroupSpan[];
/** Offset just past the verbatim span (raw group, `\\startverb` herald or ``` fence) opening at `offset`, or null for none. */
export declare function verbatimSpanEnd(text: string, offset: number): number | null;
