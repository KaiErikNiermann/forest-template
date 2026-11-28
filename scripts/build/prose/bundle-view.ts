/**
 * Bundle the AST view (scripts/dev/ast-view/main.ts and its Svelte components) for the dev server,
 * on request, the way the flow-page stage bundles the flow board. The result
 * is kept until a file in that directory changes. Node-only.
 */

import { readdirSync, statSync } from "node:fs";
import * as path from "node:path";
import * as esbuild from "esbuild";
import sveltePlugin from "esbuild-svelte";

export interface ViewBundle {
  readonly js: string;
  readonly css: string;
}

const DIR = path.join(__dirname, "..", "..", "dev", "ast-view");

/** Changes whenever a source file of the view does. */
const signature = (): string =>
  readdirSync(DIR)
    .filter((f) => /\.(ts|svelte)$/.test(f))
    .map((f) => `${f}:${statSync(path.join(DIR, f)).mtimeMs}`)
    .join("|");

let cached: { readonly key: string; readonly bundle: Promise<ViewBundle> } | null = null;

const build = async (): Promise<ViewBundle> => {
  const result = await esbuild.build({
    entryPoints: { "ast-view": path.join(DIR, "main.ts") },
    bundle: true,
    write: false,
    outdir: "/ast-view",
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

export const viewBundle = (): Promise<ViewBundle> => {
  const key = signature();
  if (cached?.key !== key) {
    const bundle = build();
    // A failed build is not kept: the next request tries again.
    bundle.catch(() => { if (cached?.bundle === bundle) cached = null; });
    cached = { key, bundle };
  }
  return cached.bundle;
};
