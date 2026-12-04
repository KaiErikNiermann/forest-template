import * as path from "node:path";

import type { Stage } from "../types";

/**
 * The theme files pages load, put into output/notes/: the bundled script and
 * stylesheet, the fonts, the site icon. The only copy: forester runs with
 * --no-theme (stages/forester.ts). Everything else in theme/ is a source
 * bundled by another stage (css/, katex.min.css, graph/, flow/) or not for
 * the site (dev/, simplebnf.sty).
 */
export const themeSync: Stage<"theme-sync"> = {
  name: "theme-sync",
  dependsOn: ["bundle-js", "bundle-css", "forester"],
  inputs: ["theme/style.css", "theme/forester.js", "theme/fonts/**", "theme/notes-icon.svg"],
  outputs: ["output/notes/style.css", "output/notes/forester.js", "output/notes/fonts/**", "output/notes/notes-icon.svg"],
  run: async (ctx) => {
    for (const file of ["style.css", "forester.js", "notes-icon.svg"]) {
      await ctx.fs.copy(`${ctx.root}/theme/${file}`, `${ctx.root}/output/notes/${file}`);
    }
    for (const font of await ctx.fs.glob(["theme/fonts/**"])) {
      const rel = path.relative(`${ctx.root}/theme`, font);
      await ctx.fs.copy(font, `${ctx.root}/output/notes/${rel}`);
    }
  },
};
