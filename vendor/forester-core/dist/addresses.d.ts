/**
 * Tree addresses: which are taken, and the next free one. A port of the forester
 * compiler's own allocator (`next_uri` and its helpers in lib/compiler/URI_util.ml of
 * KaiErikNiermann/forester at 23e53a9, the fork the notes forest builds with), so an
 * editor that allocates an address agrees with `forester new`:
 *
 * - an address is `prefix-KEY` or `KEY`, where KEY is exactly 4 base36 digits, read
 *   case-insensitively (stems of another width, like `index`, claim no number);
 * - a tree file's name and an inline `\subtree[addr]` both claim an address;
 * - each prefix has its own numbers, and the next is one past the highest claimed;
 * - an address whose VS Code local-history bucket would equal an existing file's is
 *   skipped (microsoft/vscode#334832: two such files share their saved history).
 */
export declare const STEM_WIDTH = 4;
/** The number a 4-character base36 stem stands for, case-insensitively; null for any other stem. */
export declare function keyOfStem(stem: string): number | null;
/** An address split at its last `-` into prefix and key; null when the part after it is not a key. */
export declare function splitStem(stem: string): {
    readonly prefix: string | null;
    readonly key: number;
} | null;
/** `key` in base36, at least 4 digits wide. */
export declare function base36(key: number): string;
/** The address of `key` under `prefix` (none, or empty, for an unprefixed address). */
export declare function renderAddress(prefix: string | null, key: number): string;
/**
 * Addresses claimed by inline `\subtree[addr]` in a tree source. A scan, not a parse,
 * as in the compiler: it must work on a source that does not parse, and a stem read
 * out of a comment only spends an address. The id ends at `]` on the same line.
 */
export declare function inlineStems(source: string): string[];
/** One stem's share of VS Code's 32-bit local-history path hash ($h \gets 31h + c$ over its characters). */
export declare function historyContrib(stem: string): number;
/**
 * Whether `stem` would share a local-history bucket with one of `fileStems`: for equal
 * lengths in one directory the shared path prefix and suffix cancel, so the stems'
 * own contributions decide it.
 */
export declare function collidesInLocalHistory(fileStems: readonly string[], stem: string): boolean;
/** What is claimed: every tree file's stem, and every inline subtree's. */
export interface Claims {
    readonly fileStems: readonly string[];
    readonly inlineStems: readonly string[];
}
export type AllocationMode = 'sequential' | 'random';
/**
 * The next free address under `prefix`: one past the highest key that prefix claims
 * (so 0001 in an empty forest), or a random unclaimed key; in both cases stepping over
 * keys whose address collides in VS Code's local history.
 */
export declare function nextAddress(claims: Claims, opts?: {
    readonly prefix?: string | null;
    readonly mode?: AllocationMode;
    readonly random?: () => number;
}): string;
