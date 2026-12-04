import * as path from "node:path";
import * as esbuild from "esbuild";
import type { Stage } from "../types";

/**
 * Bundle theme/css/index.css → theme/style.css via the esbuild CSS API — the
 * exact twin of bundle-js, which does the same for the browser TypeScript. The
 * stylesheet is authored as a tree of small files under theme/css/ and shipped
 * as the single theme/style.css the page has always linked, so nothing
 * downstream (theme-sync, render/shell.ts, the template sync) has to know the
 * split happened.
 *
 * `external` is what keeps that transparent. Without it esbuild would try to
 * resolve every url() against the importing file and rewrite the path; with it,
 * font references are copied through byte-for-byte, so `url('fonts/…')` keeps
 * resolving relative to output/notes/ the way it does today.
 *
 * `target` is the oldest browser set on which this project's whole CSS feature
 * floor (@layer, :where(), @property, nesting, color-mix()) is available. It is
 * deliberately not lower: everything we use is Baseline, so esbuild has nothing
 * to lower, and the bundle is then a faithful concatenation of the sources
 * rather than a transformed one — which is what makes a diff of theme/style.css
 * worth reading.
 *
 * Not minified, for the same reason: theme/style.css is committed, and a
 * committed artifact you cannot diff is a committed artifact nobody reviews.
 */
export const bundleCss: Stage<"bundle-css"> = {
  name: "bundle-css",
  dependsOn: [],
  inputs: ["theme/css/**/*.css", "theme/katex.min.css"],
  outputs: ["theme/style.css"],
  run: async (ctx) => {
    await esbuild.build({
      entryPoints: [path.join(ctx.root, "theme", "css", "index.css")],
      bundle: true,
      minify: false,
      sourcemap: false,
      logLevel: "warning",
      target: ["chrome120", "firefox128", "safari16.4"],
      external: ["*.woff2", "*.woff", "*.otf", "*.ttf", "*.svg", "*.png"],
      outfile: path.join(ctx.root, "theme", "style.css"),
    });
    ctx.logger.info("bundled theme/css/index.css → theme/style.css");
  },
};
