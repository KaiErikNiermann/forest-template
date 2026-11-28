/**
 * Detect handrolled LaTeX where a forester macro already exists. Used by the notes
 * forest's build (macro-check) and the extension's validator; until 2026-11-28 each
 * kept its own copy, held in step by a golden test.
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
 * Invert `base-macros.tree`: expansion → the macro that stands for it. Zero-arity
 * definitions with a distinctive body only; the first definition wins, so an earlier
 * macro is never shadowed by a later synonym.
 */
export declare function buildInverseIndex(baseMacrosSrc: string): MacroIndex;
/** Expansions (or macro names) this file has explicitly excused. */
export declare function allowedByPragma(src: string): ReadonlySet<string>;
/**
 * Every math span in `treeSrc` that spells out an indexed expansion. One hit per
 * (span, macro) pair — a span with three stray `\mathbb{N}`s is one thing to edit.
 */
export declare function findHandrolls(treeSrc: string, index: MacroIndex): readonly Handroll[];
