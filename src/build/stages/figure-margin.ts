import { createHash } from "node:crypto";
import { open, readdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { FIGURE_MARGIN_PT, hasMargin, widenSvg } from "../figure-margin";
import type { Stage } from "../types";

const NOTES = "output/notes";
const RESOURCES = "build/resources";
/** An SVG's root tag is in its first lines; the marker is read from this much. */
const HEAD_BYTES = 1024;
const CODE_DEPS = ["src/build/figure-margin.ts", "src/build/stages/figure-margin.ts"];

const headOf = async (file: string): Promise<string> => {
  const handle = await open(file, "r");
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    return buffer.toString("utf-8", 0, bytesRead);
  } finally {
    await handle.close();
  }
};

/** Forester's LaTeX figures: the hash-named SVGs it plants beside the pages (not a tree's own attachments, which keep their names). */
const figureNames = async (root: string): Promise<readonly string[]> =>
  (await readdir(path.join(root, NOTES))).filter((n) => /^[0-9a-f]{32}\.svg$/.test(n));

const unmarked = async (root: string, names: readonly string[]): Promise<readonly string[]> => {
  const flags = await Promise.all(names.map(async (n) => hasMargin(await headOf(path.join(root, NOTES, n)))));
  return names.filter((_n, i) => !flags[i]);
};

/**
 * figure-margin: give every LaTeX figure's SVG a margin (figure-margin.ts says why).
 *
 * The rewrite starts from the SVG dvisvgm wrote (forester keeps it in
 * build/resources/<hash>.svg), never from the published copy, so a changed
 * margin cannot compound. A published SVG carrying the current marker is left
 * alone, which is what makes a warm build free: the stage's key is the margin and
 * the names of the figures that lack the marker (all of them after forester has
 * planted fresh copies, none after this stage ran), so it runs only when there is
 * something to rewrite and costs one 1 KiB read per figure to find out.
 */
export const figureMargin: Stage<"figure-margin"> = {
  name: "figure-margin",
  dependsOn: ["forester"],
  // The published figures are read and rewritten, so the executor stores the key they have after the run (executor.ts, inputsMayOverlapOutputs).
  inputs: [`${RESOURCES}/*.svg`, `${NOTES}/*.svg`, ...CODE_DEPS],
  outputs: [`${NOTES}/*.svg`],
  cacheKey: async (ctx) => {
    const todo = await unmarked(ctx.root, await figureNames(ctx.root));
    return createHash("sha256").update(`${FIGURE_MARGIN_PT}\0`).update(todo.join("\0")).digest("hex");
  },
  run: async (ctx) => {
    const todo = await unmarked(ctx.root, await figureNames(ctx.root));
    let rewritten = 0;
    await Promise.all(
      todo.map(async (name) => {
        const published = path.join(ctx.root, NOTES, name);
        const original = path.join(ctx.root, RESOURCES, name);
        const source = await readFile((await ctx.fs.exists(original)) ? original : published, "utf-8");
        const widened = widenSvg(source, FIGURE_MARGIN_PT);
        if (widened === source) return;
        await writeFile(published, widened);
        rewritten += 1;
      }),
    );
    ctx.logger.info(`${rewritten} figure(s) widened by ${FIGURE_MARGIN_PT}pt`);
  },
};
