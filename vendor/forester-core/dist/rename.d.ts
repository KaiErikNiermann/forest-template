import { type LinkPattern } from './completion.js';
export interface TreeSource {
    /** Path of the tree file, as the host names it (relative or absolute). */
    readonly path: string;
    readonly text: string;
}
export interface TextEdit {
    readonly path: string;
    readonly start: number;
    readonly end: number;
    readonly text: string;
}
export interface RenamePlan {
    /** The tree's file, renamed; none when the tree is an inline subtree. */
    readonly move: {
        readonly from: string;
        readonly to: string;
    } | null;
    /** Non-overlapping edits, sorted by path then offset. */
    readonly edits: readonly TextEdit[];
}
export type RenameResult = {
    readonly ok: true;
    readonly plan: RenamePlan;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * The plan for renaming the tree at address `from` to `to` across `sources` (every
 * tree file of the forest). Refused when `to` is not a valid address or is already
 * claimed (case-insensitively, as the allocator compares), or when nothing claims
 * `from`. `linkPatterns` are the workspace's link forms; the built-in forms are always
 * rewritten, the custom ones on top.
 */
export declare function renamePlan(sources: readonly TreeSource[], from: string, to: string, linkPatterns?: readonly LinkPattern[]): RenameResult;
/** `text` with `edits` (all for one file) applied, last first so offsets hold. */
export declare function applyEdits(text: string, edits: readonly TextEdit[]): string;
