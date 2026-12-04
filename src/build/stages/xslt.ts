import * as path from "node:path";
import type { Stage } from "../types";
import { hashFiles } from "../hash";
import { incrementalMap } from "../incremental";
import { renderForesterXml } from "../render/render";
import { parseMacroSigs, flagsOf, type SigDiagnostic } from "@forester/core";
import { createRenderPool, type RenderPool } from "../render/pool";

const STAGE_OUT = "build/stage/xslt";
const CONCURRENCY = 16;
/** Pages rendered in process before the rest go to the worker pool: an edit's pages stay here. */
const IN_PROCESS = 64;

/**
 * Render each output/notes/<id>/index.xml → staged HTML using the in-process TS
 * renderer (src/build/render/), which replaced the libxslt/`xsltproc`
 * pipeline. The stage name and `build/stage/xslt/` output contract are kept for
 * the downstream inline-verso/publish stages; only the engine changed.
 *
 * Rendering is per-file incremental (see incrementalMap): only XMLs whose
 * content — or the renderer/sig fingerprint — changed are re-rendered, so an
 * edit to one tree re-renders one page instead of the whole forest.
 */
/** What the build-time math render depends on besides the renderer's own files. */
const KATEX_INPUTS = ["theme/dev/javascript-source/katex-config.ts", "node_modules/katex/package.json"];

export const xslt: Stage<"xslt"> = {
  name: "xslt",
  dependsOn: ["forester"],
  inputs: [
    "output/notes/**/index.xml",
    // The renderer IS the theme now — edits to it must invalidate the cache.
    "src/build/render/**/*.ts",
    // Construct signatures (the single source of option constraints) live here.
    "trees/base-macros.tree",
    // Formulas are rendered here (render/math.ts): KaTeX's settings and version are inputs too.
    ...KATEX_INPUTS,
  ],
  outputs: ["build/stage/xslt/**/index.html"],
  run: async (ctx) => {
    const inDir = path.join(ctx.root, "output", "notes");
    const outRoot = path.join(ctx.root, STAGE_OUT);
    const baseMacrosPath = path.join(ctx.root, "trees", "base-macros.tree");

    // Parse the construct `%! sig`s once; the `\embed` opts schema is the only one
    // the renderer validates against (others drive the editor; see sig.ts).
    const sigs = parseMacroSigs((await ctx.fs.read(baseMacrosPath)).toString("utf-8"));
    const embedSig = sigs.get(String.raw`\embed`);
    const embedFlags = embedSig ? flagsOf(embedSig, "opts") : undefined;

    // Fingerprint every page key with the renderer source + sig source, so any
    // change to the renderer or base macros re-renders all pages (matching the
    // whole-stage cache), while an edit to one tree re-renders only that page.
    const rendererFiles = await ctx.fs.glob(["src/build/render/**/*.ts", ...KATEX_INPUTS]);
    const fingerprint = await hashFiles(ctx.root, [...rendererFiles, baseMacrosPath]);

    const violations: string[] = [];
    const note = (rel: string, d: SigDiagnostic): void => {
      violations.push(`${rel}: ${d.construct} ${d.param ? `'${d.param}'` : ""} — ${d.message}`);
    };
    // The first IN_PROCESS pages render here; past that, pages go to worker threads (render/pool.ts).
    // Measured 2026-11-27: an edit re-rendering 32 pages gained 0.45 s from the pool at +1.1 GB peak
    // memory (961 MB -> 2.1 GB), not worth it; a full re-render of 961 pages went 15 s -> 5.3 s.
    let renderedHere = 0;
    let pool: RenderPool | null = null;
    try {
    const result = await ctx.time("render pages", () => incrementalMap(ctx, {
      cacheId: "xslt",
      inputGlob: "output/notes/**/index.xml",
      inRoot: inDir,
      outRoot,
      fingerprint,
      concurrency: CONCURRENCY,
      toOutRel: (rel) => rel.replace(/index\.xml$/, "index.html"),
      render: async (content, inputRel) => {
        const rel = path.dirname(inputRel);
        const xml = content.toString("utf-8");
        if (renderedHere < IN_PROCESS) {
          renderedHere += 1;
          return renderForesterXml(xml, { ...(embedFlags ? { embedFlags } : {}), onSigDiagnostic: (d) => { note(rel, d); } });
        }
        pool ??= createRenderPool(embedFlags);
        const { html, diagnostics } = await pool.render(xml);
        for (const d of diagnostics) note(rel, d);
        return html;
      },
    }));

    // Pages finish in any order on the pool: the warnings are listed in a stable one.
    violations.sort();
    for (const v of violations) ctx.logger.warn(`[sig] ${v}`);
    if (process.env["STRICT_SIG"] === "1" && violations.length > 0) {
      throw new Error(`${violations.length} construct-signature violation(s) (STRICT_SIG=1)`);
    }
    await ctx.time("commit", () => result.commit());
    ctx.logger.info(
      `rendered ${result.processed} html file(s) (skipped ${result.skipped}, removed ${result.removed}) → ${STAGE_OUT}/`,
    );
    } finally {
      await (pool as RenderPool | null)?.close();
    }
  },
};
