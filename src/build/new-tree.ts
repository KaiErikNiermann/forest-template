/**
 * A new tree file, as this forest writes one (src/create_tree.py): what
 * `forester new` writes (its `\date`), `\import{base-macros}`, then the taxon and
 * title read from a typed `thm: Title`. The address is @forester/core's nextAddress
 * over the forest's claims (addresses.ts), the content its newTreeContent, so the
 * page, the VS Code extension and Neovim allocate and fill trees the same way.
 */
import { newTreeContent, nextAddress, parseTaxonAndTitle, treeDate } from "@forester/core";
import { unlink, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { forestClaims, treeDirs } from "./addresses";
import { forestTaxa } from "./taxa";

export interface NewTree {
  readonly address: string;
  /** Relative to the forest root, e.g. `trees/00KQ.tree`. */
  readonly file: string;
  readonly content: string;
}

/**
 * The tree to create from `input` (`thm: Title`, or a bare title): its address and
 * source. The taxon takes the forest's own spelling when a tree already uses it
 * (`thm` reads as `theorem`, which this forest writes `Theorem`).
 */
export const planNewTree = async (root: string, input: string, now: Date): Promise<NewTree> => {
  const [claims, taxa, dirs] = await Promise.all([forestClaims(root), forestTaxa(root), treeDirs(root)]);
  const address = nextAddress(claims, { prefix: null });
  const parsed = parseTaxonAndTitle(input);
  const taxon = parsed.taxon === undefined ? undefined : (taxa.find((t) => t.uses > 0 && t.taxon.toLowerCase() === parsed.taxon!.toLowerCase())?.taxon ?? parsed.taxon);
  const date = treeDate(now);
  const content = newTreeContent(`\\date{${date}}\n\n\\import{base-macros}\n\n`, { date, taxon, title: parsed.title === "" ? undefined : parsed.title });
  return { address, file: path.posix.join(dirs[0] ?? "trees", `${address}.tree`), content };
};

/** Write `tree` as a new file; refused (never overwritten) when one is already there. */
export const writeNewTree = async (root: string, tree: NewTree): Promise<void> => {
  await writeFile(path.join(root, tree.file), tree.content, { flag: "wx" });
};

/** Take back a tree just written, when what was to transclude it could not be written. */
export const removeNewTree = async (root: string, tree: NewTree): Promise<void> => {
  await unlink(path.join(root, tree.file));
};
