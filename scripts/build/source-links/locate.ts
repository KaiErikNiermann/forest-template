/**
 * source-links/locate.ts — every tree address → the file and line it is written on.
 *
 * A tree's address is claimed two ways, and both are resolved here:
 *   - a file, `trees/00E0.tree` → `00E0`, located at line 1;
 *   - an inline `\subtree[00E4]{…}` anywhere inside a file, at any nesting
 *     depth, located at the line its backslash is on.
 *
 * Anonymous `\subtree{…}` claim no address (forester gives them no `uri`, and so
 * no slug or graph button either), so they are absent by construction — a header
 * for one simply gets no source button.
 *
 * Addresses are compared case-insensitively by the compiler (URI_util.ml), so
 * `008j` and `008J` are the same tree; the map is keyed case-folded to match.
 */
import { scanSource, lineStarts, lineOf, fileIdOf } from "@forester/core";

export interface SourceLocation {
  /** Repo-relative POSIX path — `trees/00E0.tree`. Never absolute: it ships. */
  readonly file: string;
  /** 1-based line of the tree's declaration. */
  readonly line: number;
}

/** Case-folded exactly as the compiler folds addresses. */
export const addressKey = (address: string): string => address.toLowerCase();

/**
 * Locate every address claimed by one file. `relPath` must already be
 * repo-relative and POSIX-separated — it is what ends up in the published JSON.
 */
export const locationsInSource = (
  source: string,
  relPath: string,
): ReadonlyMap<string, SourceLocation> => {
  const fileId = fileIdOf(relPath);
  const found = new Map<string, SourceLocation>([[addressKey(fileId), { file: relPath, line: 1 }]]);
  const starts = lineStarts(source);
  for (const decl of scanSource(source, fileId).decls) {
    // First claim wins: a duplicate id within one file is a collision the
    // compiler already warns about, and the earlier one is the one it kept.
    const key = addressKey(decl.id);
    if (!found.has(key)) found.set(key, { file: relPath, line: lineOf(starts, decl.offset) });
  }
  return found;
};

/** Merge per-file maps into the forest-wide index, in a stable file order. */
export const locateAll = (
  files: readonly { readonly relPath: string; readonly source: string }[],
): ReadonlyMap<string, SourceLocation> => {
  const all = new Map<string, SourceLocation>();
  for (const { relPath, source } of [...files].sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    for (const [key, loc] of locationsInSource(source, relPath)) {
      if (!all.has(key)) all.set(key, loc);
    }
  }
  return all;
};
