import * as path from "node:path";
import type { Stage } from "../types";
import { fileHash } from "../file-hash";
import { hashFiles } from "../hash";
import { allOccurrencesInXml, edgesFromOccurrences, type XmlEdge } from "../graph/xml-edges";
import type { StageContext } from "../types";

/**
 * `output/notes/graph/data.json`, the graph page's data: a node per tree and
 * the links and transclusions between them.
 *
 * The nodes are the trees in `forest.json`, which forester writes in its own
 * build (title, taxon, tags), less the machinery trees below. They used to come
 * from the vendored extractor, which ran `forester query all` again, a second
 * forester run of ~0.8 s for the same facts, and added each tree's absolute
 * source path to the published file, which nothing on the page reads.
 *
 * The edges are read from the evaluated XML forester wrote (graph/xml-edges.ts),
 * not regex-scanned from the source: a scan attributes a link to every node
 * sharing the source file, so each inline `\subtree` inherits the whole file's
 * links and each repeated mention becomes another parallel edge (on a ~750-node
 * forest, 1.5k real links became 49,726 edges, enough to OOM the graph page).
 * The XML has each link resolved and placed in the tree that contains it, and
 * macro-made references (`\cite`) too; repeats collapse into a `weight`.
 */

/**
 * Trees that are machinery, not notes. The macro tree is imported by every file
 * in the forest, so as a node it is a hub with an edge to everything and it
 * drags the whole layout into itself. Edit this list to name the
 * infrastructure trees kept out of your graph.
 */
const EXCLUDED_NODES = ["base-macros", "erct-latex-preamble"] as const;

/** What decides a page's occurrences besides its XML: a change to any of these reads every page again. */
const EDGE_CODE = [
  "src/build/graph/*.ts",
  "src/build/render/parse.ts",
  "src/build/render/ast.ts",
  "src/build/source-span.ts",
  "vendor/forester-core/dist/*.js",
] as const;

/** A page's occurrences as `[source, target, type]`, kept by the hash of the XML they were read from. */
interface EdgeCache {
  readonly code: string;
  readonly pages: Readonly<Record<string, { readonly xml: string; readonly edges: readonly (readonly [string, string, XmlEdge["type"]])[] }>>;
}

const cachePath = (root: string): string => path.join(root, "build", ".cache", "graph-edges.json");

/**
 * Each page's occurrences: read from its XML when that changed since the last
 * run, else from the cache. An edit changes the XML of the edited tree and
 * the pages showing it, so a warm run parses those and not the other ~900.
 * The cache holds every page's occurrences (a few hundred KB): bought for the
 * ~2.5 s a full read of the forest's XML took.
 */
const pageOccurrences = async (ctx: StageContext, addresses: readonly string[]): Promise<{ readonly perPage: readonly (readonly XmlEdge[])[]; readonly read: number }> => {
  const code = await hashFiles(ctx.root, await ctx.fs.glob([...EDGE_CODE]));
  let prev: EdgeCache["pages"] = {};
  try {
    const cached = JSON.parse((await ctx.fs.read(cachePath(ctx.root))).toString("utf-8")) as EdgeCache;
    if (cached.code === code) prev = cached.pages;
  } catch { /* no cache yet, or unreadable: every page is read */ }
  const next: Record<string, EdgeCache["pages"][string]> = {};
  let read = 0;
  const perPage = await Promise.all(addresses.map(async (address): Promise<readonly XmlEdge[]> => {
    const page = path.join(ctx.root, "output", "notes", address, "index.xml");
    const xml = await fileHash(ctx.root, page);
    if (xml === null) return [];
    const hit = prev[address];
    if (hit?.xml === xml) {
      next[address] = hit;
      return hit.edges.map(([source, target, type]) => ({ source, target, type }));
    }
    read += 1;
    const edges = allOccurrencesInXml(address, (await ctx.fs.read(page)).toString("utf-8"));
    next[address] = { xml, edges: edges.map((e) => [e.source, e.target, e.type] as const) };
    return edges;
  }));
  await ctx.fs.mkdir(path.dirname(cachePath(ctx.root)));
  await ctx.fs.write(cachePath(ctx.root), JSON.stringify({ code, pages: next } satisfies EdgeCache));
  return { perPage, read };
};

/** A tree as forest.json lists it; the fields the graph keeps. */
interface ForestEntry {
  readonly uri: string;
  readonly title: string | null;
  readonly taxon: string | null;
  readonly tags: readonly string[];
}

export const graphData: Stage<"graph-data"> = {
  name: "graph-data",
  // Not needed to show a page: after the page stages (types.ts, Stage.background).
  background: true,
  dependsOn: ["forester"],
  inputs: [
    // The nodes are forester's list of trees, the edges are read from the evaluated pages.
    "output/notes/forest.json",
    "output/notes/**/index.xml",
    // Edge extraction is part of the output shape: an edit here must rebuild.
    "src/build/graph/*.ts",
    "src/build/render/parse.ts",
    "src/build/render/ast.ts",
    "src/build/source-span.ts",
    "vendor/forester-core/dist/*.js",
    "src/build/stages/graph-data.ts",
  ],
  outputs: ["output/notes/graph/data.json"],
  run: async (ctx) => {
    const outPath = path.join(ctx.root, "output", "notes", "graph", "data.json");
    await ctx.fs.mkdir(path.dirname(outPath));
    const excluded = new Set<string>(EXCLUDED_NODES);
    const forest = JSON.parse((await ctx.fs.read(path.join(ctx.root, "output", "notes", "forest.json"))).toString("utf-8")) as readonly ForestEntry[];
    const nodes = forest.filter((t) => !excluded.has(t.uri)).map((t) => ({ id: t.uri, title: t.title, taxon: t.taxon, tags: t.tags }));
    const ids = nodes.map((n) => n.id);
    const occurrences = await ctx.time("page edges", () => pageOccurrences(ctx, ids));
    const edges = edgesFromOccurrences(ids, occurrences.perPage);
    // Compact: this file is downloaded by every visit to /notes/graph/.
    await ctx.fs.write(outPath, JSON.stringify({ nodes, edges }));

    ctx.logger.info(
      `${nodes.length} nodes · ${edges.length} edges · ${occurrences.read}/${ids.length} pages read`,
    );
  },
};
