/**
 * Address → source location.
 *
 * A finding comes back from the browser labelled with a subtree address, which
 * is what the reader sees but not what the author edits. Both halves of the
 * address space have to be scanned to answer "which file, which line": a tree
 * is claimed by its filename *and* by any inline `\subtree[id]{…}`, the same
 * pair of claims the compiler's URI_util.ml resolves (and the same pair the
 * `forest-address.py` harness reads). Looking only at filenames would leave
 * every subtree finding unattributed.
 */

import * as path from "node:path";

export interface SourceLocation {
  /** Repo-relative path, e.g. `trees/00JC.tree`. */
  readonly file: string;
  /** 1-indexed line of the `\subtree[…]` that claims the address, or 1. */
  readonly line: number;
}

const SUBTREE_CLAIM = /\\subtree\[([^\]\s]+)]/g;

/** Index every address in the forest, case-folded as forester compares them. */
export function indexAddresses(
  files: readonly { readonly relPath: string; readonly text: string }[],
): ReadonlyMap<string, SourceLocation> {
  const index = new Map<string, SourceLocation>();
  for (const { relPath, text } of files) {
    index.set(path.basename(relPath, ".tree").toLowerCase(), { file: relPath, line: 1 });
    const lines = text.split("\n");
    for (const [i, line] of lines.entries()) {
      for (const match of line.matchAll(SUBTREE_CLAIM)) {
        const address = match[1];
        if (address) index.set(address.toLowerCase(), { file: relPath, line: i + 1 });
      }
    }
  }
  return index;
}

export function locate(
  index: ReadonlyMap<string, SourceLocation>,
  address: string,
): SourceLocation | null {
  return index.get(address.toLowerCase()) ?? null;
}
