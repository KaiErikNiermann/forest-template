import * as path from "node:path";
import { toHtml } from "hast-util-to-html";
import type { ElementContent } from "hast";
import type { Stage, StageContext } from "../types";
import { hashFiles } from "../hash";
import { parseTree } from "../render/parse";
import { HTML_OPTIONS } from "../render/serialize";
import { buildIndex } from "../render/index-pass";
import { deepText, renderContent } from "../render/content";
import type { Content, FrTree } from "../render/ast";
import type { RenderContext } from "../render/context";

/**
 * notation-registry — build `output/notes/notation.json`, the cross-tree lookup
 * behind the math-symbol hover popovers.
 *
 * `\notation{addr}{body}` (trees/base-macros.tree) wraps a symbol's TeX in
 * KaTeX's `\htmlData`, so the rendered DOM carries `data-notation="addr"`. The
 * documentation itself lives in the forester tree at `addr`; this stage renders
 * each referenced tree's title and a short summary to HTML once, at build time,
 * so the client needs one small fetch instead of N page loads.
 *
 * Why a dedicated file rather than the existing `output/notes/forest.json`:
 * that index is ~600 entries and flattens `\meta` values to plain strings, so
 * it cannot carry rendered forester content (math, links). This one holds only
 * the documented symbols and is fetched lazily, on pages that have one.
 */

const BASE_MACROS = "trees/base-macros.tree";
const OUT_REL = "output/notes/notation.json";

/** `\notation{<addr>}` — the first argument only; addresses never contain braces. */
const CALL_RE = /\\notation\{([^{}]+)\}/g;

/**
 * Sources whose content decides the emitted HTML: the renderer modules, and
 * this stage itself (its summary/title extraction is part of the output shape,
 * so an edit here must invalidate the cache).
 */
const CODE_DEPS = [
  "src/build/render/{parse,content,index-pass,ast,context}.ts",
  "src/build/stages/notation-registry.ts",
];

export interface NotationEntry {
  readonly addr: string;
  readonly href: string;
  /** Rendered title HTML — may contain `\(…\)`, so the client re-runs KaTeX. */
  readonly title: string;
  /** Plain-text title, for the accessible link label. */
  readonly titleText: string;
  readonly taxon: string | null;
  /** Rendered summary HTML — may contain `\(…\)`. */
  readonly summary: string;
}

export interface NotationRegistry {
  readonly version: 1;
  readonly entries: Readonly<Record<string, NotationEntry>>;
}

/**
 * Strip forester line comments (`%` to end of line, `\%` escaped) so the doc
 * comments above `\notation` — which spell out its own call shape — are not
 * mistaken for real call sites.
 */
const stripComments = (source: string): string =>
  source
    .split("\n")
    .map((line) => {
      const at = line.search(/(?<!\\)%/);
      return at < 0 ? line : line.slice(0, at);
    })
    .join("\n");

/** Every distinct tree address referenced by a `\notation{…}` call. */
const referencedAddrs = (source: string): readonly string[] =>
  [...new Set([...stripComments(source).matchAll(CALL_RE)].map((m) => (m[1] ?? "").trim()))]
    .filter((a) => a.length > 0)
    .sort();

/** Nodes as the page writes them; a formula's raw KaTeX HTML must stay markup, not become text. */
export const html = (nodes: readonly ElementContent[]): string =>
  toHtml({ type: "root", children: [...nodes] }, HTML_OPTIONS);

/**
 * Citation markers render as a `[0]` placeholder that the page's
 * `numberCitations()` rewrites on load. Popover content is injected long after
 * that pass has run — and its numbering is page-scoped anyway — so a citation
 * lifted into a summary would sit there reading "[0]" forever. Drop them; the
 * "Read the full note" link goes to the tree that has the real reference list.
 */
const stripCitations = (nodes: readonly Content[]): readonly Content[] =>
  nodes.flatMap<Content>((n) => {
    if (n.type === "html") {
      if ((n.attrs["class"] ?? "").split(/\s+/).includes("citation")) return [];
      return [{ ...n, children: stripCitations(n.children) } satisfies Content];
    }
    if (n.type === "fr-simple") {
      return [{ ...n, children: stripCitations(n.children) } satisfies Content];
    }
    return [n];
  });

/**
 * The popover body: an explicit `\meta{gloss}{…}` when the tree provides one,
 * else its first paragraph. The fallback is what lets an ordinary Definition
 * tree (e.g. 009z for \baire) be a documentation target with no edits at all.
 */
const summaryNodes = (tree: FrTree): readonly Content[] => {
  const gloss = tree.frontmatter.metas.find((m) => m.name === "gloss");
  if (gloss) return stripCitations(gloss.children);
  const para = tree.mainmatter.find(
    (n) =>
      (n.type === "html" && n.tag === "p") || (n.type === "fr-simple" && n.tag === "p"),
  );
  return para ? stripCitations([para]) : [];
};

const readEntry = async (
  ctx: StageContext,
  addr: string,
): Promise<NotationEntry | null> => {
  const xmlPath = path.join(ctx.root, "output", "notes", addr, "index.xml");
  if (!(await ctx.fs.exists(xmlPath))) {
    ctx.logger.warn(String.raw`\notation{${addr}} → no such tree (output/notes/${addr}/index.xml)`);
    return null;
  }
  const root = parseTree((await ctx.fs.read(xmlPath)).toString("utf-8"));
  const baseUrl = root.attrs["base-url"] ?? "/";
  const renderCtx: RenderContext = {
    baseUrl,
    index: buildIndex(root),
    inBackmatter: false,
    currentTree: root,
  };
  // A subtree's <fr:title> carries its whole ancestor path ("Parent › Child"),
  // with the ancestors as links. Keep the trailing segment; the breadcrumb is
  // noise in a popover header.
  const titleNodes = leafTitle(root.frontmatter.title);
  return {
    addr,
    href: root.frontmatter.route ?? `${baseUrl}${addr}/`,
    title: html(renderContent(titleNodes, renderCtx)),
    titleText: deepText(titleNodes).trim(),
    taxon: root.frontmatter.taxon ?? null,
    summary: html(renderContent(summaryNodes(root), renderCtx)),
  };
};

/** Drop everything up to and including the last "›" separator. */
const leafTitle = (nodes: readonly Content[]): readonly Content[] => {
  let last = -1;
  for (const [i, n] of nodes.entries()) {
    if (n.type === "text" && n.value.includes("›")) last = i;
  }
  if (last < 0) return nodes;
  const sep = nodes[last];
  const tail = sep?.type === "text" ? sep.value.slice(sep.value.lastIndexOf("›") + 1) : "";
  const rest = nodes.slice(last + 1);
  return tail.trim() ? [{ type: "text", value: tail.trimStart() }, ...rest] : rest;
};

export const notationRegistry: Stage<"notation-registry"> = {
  name: "notation-registry",
  // Not needed to show a page: after the page stages (types.ts, Stage.background).
  background: true,
  dependsOn: ["forester"],
  inputs: [BASE_MACROS, "output/notes/**/index.xml", ...CODE_DEPS],
  outputs: [OUT_REL],
  // The `output/notes/**/index.xml` glob above is deliberately coarse so the
  // watcher re-dispatches on any tree edit; hash only what is actually read, so
  // an unrelated tree does not invalidate the registry.
  cacheKey: async (ctx) => {
    const base = path.join(ctx.root, BASE_MACROS);
    const src = (await ctx.fs.read(base)).toString("utf-8");
    const xmls = referencedAddrs(src).map((a) =>
      path.join(ctx.root, "output", "notes", a, "index.xml"),
    );
    const deps = await ctx.fs.glob(CODE_DEPS);
    return hashFiles(ctx.root, [base, ...xmls, ...deps]);
  },
  run: async (ctx) => {
    const src = (await ctx.fs.read(path.join(ctx.root, BASE_MACROS))).toString("utf-8");
    const addrs = referencedAddrs(src);
    const resolved = await Promise.all(addrs.map((a) => readEntry(ctx, a)));

    const entries: Record<string, NotationEntry> = {};
    for (const entry of resolved) {
      if (entry) entries[entry.addr] = entry;
    }

    const outAbs = path.join(ctx.root, OUT_REL);
    await ctx.fs.mkdir(path.dirname(outAbs));
    await ctx.fs.write(outAbs, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
    ctx.logger.info(
      `notation registry: ${Object.keys(entries).length}/${addrs.length} entr(ies) → ${OUT_REL}`,
    );
  },
};
