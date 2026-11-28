import * as path from "node:path";
import * as esbuild from "esbuild";
import sveltePlugin from "esbuild-svelte";
import { toHtml } from "hast-util-to-html";
import type { Stage } from "../types";
import { themeBootstrap } from "../render/shell";

/**
 * Assemble /notes/flow/, an xyflow (Svelte Flow) board of tree pages: a command
 * palette (Ctrl K) over forest.json adds a tree as a node showing its page in
 * `?embed` mode, and a link to another tree inside a node opens that tree beside
 * it. Nodes can be dragged, resized, connected on any side and removed.
 *
 * Outputs (all under output/notes/flow/):
 *  - index.html  page shell; links are relative, so it works under any base URL
 *  - flow.js     theme/flow/main.ts and its Svelte components, bundled
 *  - flow.css    xyflow's stylesheet plus the components' <style> blocks
 */
const pageShell = (): string => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Flow board</title>
  ${toHtml(themeBootstrap())}
  <link rel="icon" type="image/svg+xml" href="../notes-icon.svg">
  <link rel="stylesheet" href="../style.css">
  <link rel="stylesheet" href="flow.css">
</head>
<body>
  <div id="flow-root"></div>
  <script type="module" src="flow.js"></script>
</body>
</html>
`;

export const flowPage: Stage<"flow-page"> = {
  name: "flow-page",
  // Not needed to show a page: after the page stages (types.ts, Stage.background).
  background: true,
  // After forester: it rewrites output/notes/ (copying theme/, so theme/flow/'s
  // sources too), which wiped this stage's output when it ran first.
  dependsOn: ["forester"],
  inputs: [
    "theme/flow/**/*.ts",
    "theme/flow/**/*.svelte",
    "theme/dev/javascript-source/forest-entry.ts",
    "scripts/build/stages/flow-page.ts",
    "scripts/build/render/shell.ts",
    "pnpm-lock.yaml",
    // A local file: dependency; reinstalling it changes these files but not
    // the lockfile.
    "node_modules/@appulsauce/snap-guides/dist/**",
  ],
  outputs: [
    "output/notes/flow/index.html",
    "output/notes/flow/flow.js",
    "output/notes/flow/flow.css",
  ],
  run: async (ctx) => {
    const outDir = path.join(ctx.root, "output", "notes", "flow");
    await ctx.fs.mkdir(outDir);

    await esbuild.build({
      entryPoints: { flow: path.join(ctx.root, "theme", "flow", "main.ts") },
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      // Svelte packages ship .svelte sources under the "svelte" export condition.
      conditions: ["svelte", "browser"],
      mainFields: ["svelte", "browser", "module", "main"],
      // Compiler warnings from inside dependencies (xyflow 2.0.3 trips
      // `state_referenced_locally`) are not ours to act on; ours still show.
      plugins: [sveltePlugin({ filterWarnings: (w) => !w.filename?.includes("node_modules") })],
      outdir: outDir,
      minify: true,
      sourcemap: false,
      logLevel: "warning",
    });
    await ctx.fs.write(path.join(outDir, "index.html"), pageShell());

    ctx.logger.info("assembled output/notes/flow/");
  },
};
