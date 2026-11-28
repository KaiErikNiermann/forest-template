/**
 * Rename a tree's address in the forest on disk, for the dev server's page editor:
 * @forester/core's renamePlan (shared with the VS Code extension's Rename Tree
 * Address) applied to the files. Every `.tree` file under the forest.toml tree
 * directories is read (subdirectories too, as forester does), and the forest's
 * `.forester-links.json` aliases are rewritten with the built-in link forms.
 */
import { activeLinkPatterns, applyEdits, renamePlan, type RenamePlan, type TreeSource } from "@forester/core";
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { treeDirs } from "./addresses";

/** Every tree file of the forest at `root`, with paths relative to it. */
export const forestSources = async (root: string): Promise<TreeSource[]> => {
  const sources: TreeSource[] = [];
  for (const dir of await treeDirs(root)) {
    const entries = await readdir(path.join(root, dir), { recursive: true }).catch(() => []);
    for (const entry of entries.filter((e) => e.endsWith(".tree"))) {
      const rel = path.join(dir, entry);
      sources.push({ path: rel, text: await readFile(path.join(root, rel), "utf8") });
    }
  }
  return sources;
};

const linkPatterns = async (root: string): Promise<ReturnType<typeof activeLinkPatterns>> => {
  try {
    return activeLinkPatterns(JSON.parse(await readFile(path.join(root, ".forester-links.json"), "utf8")));
  } catch {
    return activeLinkPatterns(null);
  }
};

export type RenameOutcome =
  | { readonly ok: true; readonly plan: RenamePlan; readonly files: number }
  | { readonly ok: false; readonly reason: string };

/** Plan the rename of `from` to `to` and write it: edited files first, then the move. */
export const renameInForest = async (root: string, from: string, to: string): Promise<RenameOutcome> => {
  const sources = await forestSources(root);
  const result = renamePlan(sources, from, to, await linkPatterns(root));
  if (!result.ok) return result;
  const byPath = new Map(sources.map((s) => [s.path, s.text]));
  const touched = [...new Set(result.plan.edits.map((e) => e.path))];
  await Promise.all(touched.map(async (p) => {
    const text = byPath.get(p);
    if (text === undefined) return;
    await writeFile(path.join(root, p), applyEdits(text, result.plan.edits.filter((e) => e.path === p)));
  }));
  if (result.plan.move !== null) await rename(path.join(root, result.plan.move.from), path.join(root, result.plan.move.to));
  return { ok: true, plan: result.plan, files: touched.length };
};
