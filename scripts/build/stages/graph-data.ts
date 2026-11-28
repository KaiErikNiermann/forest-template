import * as path from "node:path";
import type { Stage } from "../types";
import { attributeEdges, type GraphEdge, type SourceNode } from "@forester/core";

/**
 * Run the vendored extractor against `trees/` to produce
 * `output/notes/graph/data.json`. The extractor itself shells out to
 * `forester query all`; the orchestrator just invokes it.
 *
 * The extractor's *nodes* are taken as-is. Its *edges* are recomputed here (see
 * @forester/core links.ts): the vendored extractor predates that fix and
 * attributes a link to every node sharing the source file,
 * so each inline `\subtree` inherits the whole file's links and each repeated
 * mention becomes another parallel edge — on a ~750-node forest that turned 1.5k
 * real links into 49,726 edges, one SVG <line> apiece, which is enough to OOM
 * the graph page. Re-attributing each link to the subtree that encloses it and
 * collapsing repeats into a `weight` is what keeps the count honest.
 */

/**
 * Trees that are machinery, not notes. The macro tree is imported by every file
 * in the forest, so as a node it is a hub with an edge to everything and it
 * drags the whole layout into itself. (The extractor's own default exclusion,
 * `basic-macros`, is another forest's name for the same thing.) Edit this list
 * to name the infrastructure trees kept out of your graph.
 */
const EXCLUDED_NODES = ["base-macros", "erct-latex-preamble"] as const;

interface RawGraph {
  readonly nodes: readonly (SourceNode & Record<string, unknown>)[];
  readonly edges: readonly unknown[];
}

export const graphData: Stage<"graph-data"> = {
  name: "graph-data",
  // Not needed to show a page: after the page stages (types.ts, Stage.background).
  background: true,
  dependsOn: ["graph-vendor"],
  inputs: [
    "trees/**/*.tree",
    "trees/**/*.md",
    "trees/**/*.markdown",
    "forest.toml",
    "vendor/graph-view/extract",
    "build/graph-view.lock",
    // Edge attribution is part of the output shape: an edit here must rebuild.
    "vendor/forester-core/dist/*.js",
    "scripts/build/stages/graph-data.ts",
  ],
  outputs: ["output/notes/graph/data.json"],
  run: async (ctx) => {
    const outPath = path.join(ctx.root, "output", "notes", "graph", "data.json");
    await ctx.fs.mkdir(path.dirname(outPath));
    await ctx.exec("node", [
      path.join(ctx.root, "vendor", "graph-view", "extract"),
      "extract",
      `--out=${outPath}`,
      `--cwd=${ctx.root}`,
      `--exclude=${EXCLUDED_NODES.join(",")}`,
    ]);

    const raw = JSON.parse((await ctx.fs.read(outPath)).toString("utf-8")) as RawGraph;
    const edges: readonly GraphEdge[] = await attributeEdges(raw.nodes, async (p) =>
      (await ctx.fs.read(p)).toString("utf-8"),
    );
    // Compact: this file is downloaded by every visit to /notes/graph/.
    await ctx.fs.write(outPath, JSON.stringify({ nodes: raw.nodes, edges }));

    ctx.logger.info(
      `${raw.nodes.length} nodes · ${raw.edges.length} raw edges → ${edges.length} attributed`,
    );
  },
};
