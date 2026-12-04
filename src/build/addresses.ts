/**
 * The addresses a forest has claimed, read as the forester compiler reads them
 * (claims_on_disk in lib/compiler/URI_util.ml): every `.tree` file directly in each
 * directory forest.toml lists under `trees`, and the inline `\subtree[addr]` in their
 * sources. The allocation itself is @forester/core's nextAddress, shared with the
 * VS Code extension.
 */
import { inlineStems, type Claims } from "@forester/core";
import { readdir, readFile } from "node:fs/promises";
import * as path from "node:path";
import { parse } from "smol-toml";

/** The tree directories forest.toml names (default `trees`), relative to `root`. */
export const treeDirs = async (root: string): Promise<readonly string[]> => {
  try {
    const config = parse(await readFile(path.join(root, "forest.toml"), "utf8")) as { forest?: { trees?: unknown } };
    const dirs = config.forest?.trees;
    return Array.isArray(dirs) && dirs.every((d) => typeof d === "string") ? dirs : ["trees"];
  } catch {
    return ["trees"];
  }
};

/** Every claim on an address in the forest at `root`. */
export const forestClaims = async (root: string): Promise<Claims> => {
  const fileStems: string[] = [];
  const inline: string[] = [];
  for (const dir of await treeDirs(root)) {
    const abs = path.join(root, dir);
    const entries = await readdir(abs).catch(() => []);
    for (const entry of entries.filter((e) => e.endsWith(".tree"))) {
      fileStems.push(entry.slice(0, -".tree".length));
      const source = await readFile(path.join(abs, entry), "utf8").catch(() => "");
      inline.push(...inlineStems(source));
    }
  }
  return { fileStems, inlineStems: inline };
};
