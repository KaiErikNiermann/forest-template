/**
 * Bundle the dev server's two Svelte pages for the browser, on request, the way the flow-page stage
 * bundles the flow board: the AST view (src/dev/ast-view/) and the split view (src/dev/split-view/),
 * which share the split component in src/dev/split/. Each result is kept until a file in
 * its directories changes. Node-only.
 */

import { readdirSync, statSync } from "node:fs";
import * as path from "node:path";
import * as esbuild from "esbuild";
import sveltePlugin from "esbuild-svelte";

export interface ViewBundle {
  readonly js: string;
  readonly css: string;
}

export type ViewName = "ast-view" | "split-view";

const DEV = path.join(__dirname, "..", "..", "dev");

/** The directories a page's bundle reads, its own first. */
const DIRS: Readonly<Record<ViewName, readonly string[]>> = {
  "ast-view": ["ast-view", "split"],
  "split-view": ["split-view", "split"],
};

/** Changes whenever a source file of the view does. */
const signature = (name: ViewName): string =>
  DIRS[name]
    .flatMap((dir) => readdirSync(path.join(DEV, dir)).filter((f) => /\.(ts|svelte)$/.test(f)).map((f) => `${dir}/${f}:${statSync(path.join(DEV, dir, f)).mtimeMs}`))
    .join("|");

const cached = new Map<ViewName, { readonly key: string; readonly bundle: Promise<ViewBundle> }>();

const build = async (name: ViewName): Promise<ViewBundle> => {
  const result = await esbuild.build({
    entryPoints: { [name]: path.join(DEV, name, "main.ts") },
    bundle: true,
    write: false,
    outdir: `/${name}`,
    format: "esm",
    platform: "browser",
    target: "es2022",
    conditions: ["svelte", "browser"],
    mainFields: ["svelte", "browser", "module", "main"],
    plugins: [sveltePlugin({ filterWarnings: (w) => !w.filename?.includes("node_modules") })],
    logLevel: "silent",
  });
  const text = (ext: string): string => result.outputFiles.find((f) => f.path.endsWith(ext))?.text ?? "";
  return { js: text(".js"), css: text(".css") };
};

export const viewBundle = (name: ViewName = "ast-view"): Promise<ViewBundle> => {
  const key = signature(name);
  if (cached.get(name)?.key !== key) {
    const bundle = build(name);
    // A failed build is not kept: the next request tries again.
    bundle.catch(() => { if (cached.get(name)?.bundle === bundle) cached.delete(name); });
    cached.set(name, { key, bundle });
  }
  return cached.get(name)!.bundle;
};
