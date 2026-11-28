import type { Param, ParamKind, Sig } from './sig.js';
/** One tree of the forest, as `forester query all` reports it. */
export interface ForestTree {
    readonly uri: string;
    readonly title: string | null;
    readonly taxon: string | null;
    readonly metas?: Readonly<Record<string, string>> | undefined;
}
export type EntryKind = 'tree' | 'value' | 'flag';
export interface CompletionEntry {
    readonly label: string;
    readonly insertText: string;
    /** How many characters before the cursor the entry replaces. */
    readonly replace: number;
    readonly kind: EntryKind;
    readonly detail?: string;
    /** A short qualifier shown beside the label (a tree's taxon). */
    readonly description?: string;
    readonly filterText?: string;
    readonly documentation?: string;
    readonly sortText?: string;
}
/** A way of writing a link to a tree: the text before the address and what closes it. */
export interface LinkPattern {
    /** The text that starts the link, e.g. `\transclude{` or `](`. */
    readonly pattern: string;
    /** The closing character(s), e.g. `}` or `]]`. */
    readonly closingChar: string;
    /** The character that triggers completion, e.g. `{`. */
    readonly triggerChar: string;
    readonly description?: string;
}
export declare const BUILTIN_LINK_PATTERNS: readonly LinkPattern[];
/** One regex per pattern matching an unclosed link that ends at the cursor. */
export declare function linkRegexes(patterns: readonly LinkPattern[]): readonly RegExp[];
/** One regex per pattern matching a complete link, for go-to-definition (global). */
export declare function linkDefinitionRegexes(patterns: readonly LinkPattern[]): readonly RegExp[];
export declare function linkTriggerCharacters(patterns: readonly LinkPattern[]): readonly string[];
/**
 * When `linePrefix` (the line up to the cursor) ends inside a link, the address
 * typed so far; else null. The earliest-starting match wins, as one alternation would.
 */
export declare function linkContext(linePrefix: string, patterns?: readonly LinkPattern[]): {
    readonly typed: string;
} | null;
/** An entry per tree, inserting its address over the `replace` characters typed. */
export declare function treeEntries(trees: readonly ForestTree[], replace: number, opts?: {
    readonly showId?: boolean;
}): CompletionEntry[];
/** A code-language set for `@language` (highlight.js common aliases). */
export declare const LANGUAGES: readonly string[];
/**
 * A value to offer. A bare string takes the param's name as its detail; the object
 * form overrides it, for sources whose entries aren't all the same kind of thing.
 */
export type Suggestion = string | {
    readonly value: string;
    readonly detail: string;
};
/** Resolves a dynamic `@source` to its values; hosts answer what needs their files. */
export type DynamicResolver = (source: string) => readonly Suggestion[] | Promise<readonly Suggestion[]>;
/**
 * Artifact keys an `\embed` target can reference, declared in the same tree as
 * `\meta{artifact-file:KEY}{…}` (artifacts don't cross trees), in the `#artifact:KEY`
 * form an embed target takes.
 */
export declare function artifactRefs(text: string): string[];
/**
 * The dynamic sources answerable from the forest and the open document alone;
 * undefined for the rest (`@figure`, which needs the file system).
 */
export declare function resolveFromForest(source: string, trees: readonly ForestTree[], text: string): readonly Suggestion[] | undefined;
/**
 * The `\command` and 0-based brace-argument index the cursor is in, plus the text
 * typed so far in that argument, from the line up to the cursor. The cursor must be
 * inside an unmatched `{`; balanced `{…}`/`[…]`/`(…)` groups before it are earlier
 * arguments, and only brace groups advance the index, matching how `%! sig` params
 * map onto a macro's brace binders (`\embed{opts}{target}`: target is index 1).
 */
export declare function argContext(line: string): {
    readonly command: string;
    readonly argIndex: number;
    readonly typed: string;
} | null;
/** A command's parameters: a project `%! sig` first, then the builtin metadata. */
export declare function paramsFor(command: string, projectSigs: ReadonlyMap<string, Sig>): readonly Param[] | undefined;
/** The entries for the command argument the cursor is in (see `argContext`), or none. */
export declare function argumentEntries(linePrefix: string, projectSigs: ReadonlyMap<string, Sig>, resolve: DynamicResolver): Promise<CompletionEntry[]>;
/** The trigger characters of argument completion. */
export declare const ARGUMENT_TRIGGER_CHARACTERS: readonly string[];
export declare function formatKind(kind: ParamKind): string;
/** `\cmd(name?: kind, …)`, the signature shown on hover. */
export declare function formatSignature(command: string, params: readonly Param[]): string;
/**
 * The forest from `forester query all`'s JSON: an array of trees (current forester)
 * or an object keyed by address (older releases). Anything else is no forest.
 */
export declare function forestFromQuery(json: unknown): ForestTree[];
/** The link patterns a `.forester-links.json` enables: its custom ones, plus the builtins unless it turns them off. */
export declare function activeLinkPatterns(config: unknown): readonly LinkPattern[];
