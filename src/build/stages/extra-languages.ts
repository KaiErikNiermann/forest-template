import * as path from "node:path";
import * as esbuild from "esbuild";
import type { Stage } from "../types";

const SOURCE = "highlight/extra-languages.ts";

/**
 * Project-specific highlight.js languages, as a sidecar of forester.js.
 *
 * A forest that wants a language the theme does not bundle writes
 * `highlight/extra-languages.ts`, whose default export lists the
 * registrations:
 *
 *     import type { HLJSApi, Language } from "highlight.js";
 *     const mylang = (hljs: HLJSApi): Language => ({ keywords: "a b c" });
 *     export default [["mylang", mylang], ["ml", mylang]] as const;
 *
 * This stage bundles it to `output/notes/extra-languages.js`, which forester.js
 * imports before it highlights the page. Without the file the module exports an
 * empty list, so the theme source and its built bundle stay identical in every
 * forest and a template update never touches a project's languages.
 */
export const extraLanguages: Stage<"extra-languages"> = {
  name: "extra-languages",
  dependsOn: [],
  inputs: ["highlight/**/*.ts", "theme/dev/package.json"],
  outputs: ["output/notes/extra-languages.js"],
  run: async (ctx) => {
    const outFile = path.join(ctx.root, "output", "notes", "extra-languages.js");
    await ctx.fs.mkdir(path.dirname(outFile));
    if (!(await ctx.fs.exists(path.join(ctx.root, SOURCE)))) {
      await ctx.fs.write(outFile, "export default [];\n");
      ctx.logger.info(`no ${SOURCE}; wrote an empty extra-languages.js`);
      return;
    }
    await esbuild.build({
      entryPoints: [path.join(ctx.root, SOURCE)],
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2020",
      minify: true,
      sourcemap: false,
      logLevel: "warning",
      nodePaths: [path.join(ctx.root, "theme", "dev", "node_modules")],
      outfile: outFile,
    });
    ctx.logger.info(`bundled ${SOURCE} → output/notes/extra-languages.js`);
  },
};
