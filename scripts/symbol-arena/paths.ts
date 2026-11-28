import * as path from "node:path";

/** Where the arena keeps what it generates: gitignored (.scratch/), cached by content hash. */
export const arenaPaths = (root: string): { readonly dir: string; readonly svgDir: string; readonly data: string } => {
  const dir = path.join(root, ".scratch", "symbol-arena");
  return { dir, svgDir: path.join(dir, "svg"), data: path.join(dir, "data.json") };
};
