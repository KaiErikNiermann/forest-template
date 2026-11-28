/**
 * The one brace-aware scan of a `.tree` source.
 *
 * A `.tree` file holds many trees: every inline `\subtree[id]{…}` is a tree of
 * its own, nested to any depth, sharing the file with its siblings and parents.
 * Two consumers need to know where those boundaries fall:
 *
 *   - links.ts — to attribute a link to the innermost subtree containing it
 *     rather than to every tree in the file (the graph, in every host);
 *   - the notes forest's source links — to map a subtree address to the line
 *     its `\subtree[id]` is declared on.
 *
 * Verbatim spans (`!{ … }` raw groups, `\startverb … \stopverb`, ``` fences) are
 * found by @forester/core's verbatimSpanEnd, the scanner the editor uses, and
 * blanked whole: nothing in them is forester, and a `%` inside a raw group is TeX's
 * or a literal, never a comment that could swallow the group's closing brace.
 */
/** Half-open `[start, end)` of the source owned by one tree. */
export interface OwnerSpan {
    readonly start: number;
    readonly end: number;
    readonly owner: string;
}
/** Where one `\subtree[id]` is written: the offset of its backslash. */
export interface SubtreeDecl {
    readonly id: string;
    readonly offset: number;
}
export interface Scan {
    /** `source` with comments and verbatim bodies blanked, offsets preserved. */
    readonly masked: string;
    /** Ownership spans in ascending, non-overlapping offset order. */
    readonly spans: readonly OwnerSpan[];
    /** Every inline `\subtree[id]` in the file, in declaration order. */
    readonly decls: readonly SubtreeDecl[];
}
/**
 * One pass over a tree file: track brace depth to find each `\subtree[id]{…}`
 * body, and blank out everything a link cannot legitimately live in.
 *
 * Blanking rather than deleting keeps every offset equal to the original, so the
 * link regexes can run over the whole file and still be located in a span. What
 * gets blanked must also not count as structure: a `{` inside a comment or a
 * `\startverb` body would otherwise shift the depth and hand the rest of the
 * file to the wrong owner.
 */
export declare const scanSource: (source: string, fileId: string) => Scan;
/** Owner of `offset`; binary search over the ascending spans. */
export declare const ownerAt: (spans: readonly OwnerSpan[], offset: number, fallback: string) => string;
/** Offsets at which each line of `source` begins, ascending. `[0]` is line 1. */
export declare const lineStarts: (source: string) => readonly number[];
/** 1-based line containing `offset`; binary search over {@link lineStarts}. */
export declare const lineOf: (starts: readonly number[], offset: number) => number;
/** A file tree's address is its basename — `trees/00FK.tree` → `00FK`. */
export declare const fileIdOf: (sourcePath: string) => string;
