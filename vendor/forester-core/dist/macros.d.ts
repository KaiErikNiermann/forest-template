/**
 * The one parser for forester macro definitions (a forest's base-macros tree).
 *
 * Forester macro definitions look like
 *
 *   \def\Hom{#{\operatorname{\textrm{Hom}}}}
 *   \def\LT{\notation{<addr>}{\operatorname{\textrm{LT}}}}
 *   \def\Lim[arg1]{\operatorname{\textrm{lim}}_{\arg1}}
 *
 * and several tools read them: the notes forest's LaTeX shims, editor macro table
 * and build-time macro check, and the extension's handroll diagnostic (macro-index.ts).
 *
 * Brace scanning is escape-aware (`\{` and `\}` are literals, not delimiters), which
 * matters for bodies like `\def\brc[x]{#{{\mathopen{}\left\{\x\right\}\mathclose{}}}}`.
 */
export interface MacroDef {
    /** Macro name without the leading backslash, e.g. `Hom`. */
    readonly name: string;
    /** Declared parameter names, e.g. `["arg1"]` for `\def\Lim[arg1]{…}`; a lazy `[~x]` is `x`. */
    readonly args: readonly string[];
    /** Raw body text between the outermost braces, wrapper included. */
    readonly body: string;
    /** `[start, end)` of the whole definition, `\def` to its closing brace. */
    readonly range: {
        readonly start: number;
        readonly end: number;
    };
}
/**
 * Index of the `}` closing the `{` at `open`, or null when it is never closed. A
 * backslash and the character after it are skipped together, so `\{`, `\}` and `\\`
 * are literals. Null rather than -1 so a caller cannot add one to a miss by accident.
 */
export declare function matchBrace(src: string, open: number): number | null;
/**
 * Every `\def\name[a][~b]{body}` in a tree source, in source order. Whitespace may
 * separate the parts. Definitions inside `%` comments and verbatim spans (`!{…}`,
 * `\startverb`, fences: TeX's own `\def`s in a figure) are not forester's and are
 * skipped; a definition whose body never closes is skipped and the scan goes on.
 */
export declare function parseDefs(src: string): readonly MacroDef[];
/**
 * Peel the forester wrapper off a macro body, leaving the TeX it stands for:
 * `#{X}` → `X`, `\notation{addr}{X}` → `X`. Anything else is returned trimmed.
 */
export declare function unwrap(body: string): string;
/**
 * A body with forester's named parameters (`\arg1`, `\x`) replaced by TeX's
 * positional ones (`#1`, `#2`), in declaration order — the form LaTeX's
 * `\providecommand` and MathLive's macro table both take.
 */
export declare function positionalBody(def: MacroDef, body: string): string;
/** The notation address a macro is annotated with, if any: `\notation{<addr>}{…}` → `<addr>`. */
export declare function notationAddr(body: string): string | null;
/**
 * Remove `%`-to-end-of-line comments (an escaped `\%` is a literal percent).
 *
 * Needed before parsing definitions: `trees/base-macros.tree:22` carries a
 * commented-out `% Usage: \def\baire{…}`, which a comment-blind scan happily reports
 * as a real definition — a phantom that can shadow the genuine one.
 */
export declare function stripComments(src: string): string;
