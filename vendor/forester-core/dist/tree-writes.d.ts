/**
 * The invariants that make a whole-file `.tree` write safe.
 *
 * `vscode.WorkspaceEdit.createFile(uri, { overwrite: true })` replaces a file
 * wholesale, is not undoable from the editor, and leaves no trace in local
 * history when the write comes from an extension rather than a save. A wrong
 * target therefore destroys an unrelated tree silently — this has happened
 * three times (977eefb, 700c5b5, and the 2026-09-06 loss of trees/005b.tree,
 * 17,774 bytes, recovered only because it was committed).
 *
 * These are the checks every such write must pass, in any host that writes tree
 * files (the VS Code extension's edit-forest.ts routes both of its overwrite sites
 * through them; the notes forest's page editor is to follow).
 */
export type TreeWriteVerdict = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
};
/** The address a `.tree` path claims, or `null` when it is not a tree file. */
export declare const treeIdOfPath: (filePath: string) => string | null;
/**
 * The resolved path must be the file that actually claims `treeId`.
 *
 * Comparison is case-SENSITIVE on purpose. Forester's base36 alphabet is
 * uppercase, so `005b` and `005B` are different addresses that the compiler
 * treats as one on a case-folding filesystem; a glob (`workspace.findFiles`)
 * can hand back either. Writing `005b`'s content over `005B.tree` is exactly
 * the cross-file overwrite this module exists to stop.
 */
export declare const checkPathClaimsTree: (filePath: string, treeId: string) => TreeWriteVerdict;
/** Lines `renameTreeById` is allowed to add, drop or rewrite. */
export declare const RENAME_EDITABLE_LINE: RegExp;
/**
 * A rewrite must change ONLY the lines the operation is entitled to change.
 *
 * This is the structural guard: strip the editable lines from both sides and
 * the remainder must be byte-identical. Writing one tree's content over
 * another differs on essentially every line, so it cannot survive this check
 * however the path was resolved — which is what makes the class of bug
 * impossible rather than merely unlikely.
 */
export declare const checkOnlyEditableLinesChanged: (original: string, updated: string, editable?: RegExp) => TreeWriteVerdict;
/**
 * A freshly allocated tree must land on a path that did not exist before the
 * command ran. forester allocates from its forest index, and a stale index
 * hands back an address that is already spent.
 */
export declare const checkCreateTarget: (filePath: string, preExistingTreePaths: ReadonlySet<string>) => TreeWriteVerdict;
