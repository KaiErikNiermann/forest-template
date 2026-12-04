/**
 * xml-edges.ts — graph edges read from the evaluated per-tree XML.
 *
 * Forester has already resolved every link, transclusion and macro-made
 * reference by the time it writes `output/notes/<addr>/index.xml`, so the edges
 * are read off that instead of regex-scanning the source. A link is an
 * `<fr:link type="local" display-uri="ADDR">`; a transclusion is a nested
 * `<fr:tree>` whose own frontmatter names ADDR and whose `fr:src` is the
 * `\transclude` call in the page being read.
 *
 * Ownership matches the source scan (@forester/core links.ts): an edge belongs
 * to the innermost tree with its own address that contains it. So a page's walk
 * stops at a nested tree that has an address (a transcluded tree, or an inline
 * `\subtree[id]`): its links are that tree's own page's to report, and the page
 * being walked gets only a `transclude` edge for the former. Anonymous inline
 * subtrees have no address and are walked as part of the page.
 *
 * Not edges: the backmatter (references, context, backlinks and related are
 * generated from the other pages' edges), links forester wrote without an
 * `fr:src` (the parent link in a subtree's title), and trees a `\query`
 * materialised (no `fr:src` either).
 */

import type { GraphEdge } from "@forester/core";
import { dedupeEdges } from "@forester/core";
import { match, P } from "ts-pattern";
import type { Content, FrTree } from "../render/ast";
import { parseTree } from "../render/parse";
import { parseSourceSpan } from "../source-span";

export type XmlEdge = Omit<GraphEdge, "weight">;

/** One link or transclusion in a page, with the source span that made it. */
export interface XmlOccurrence extends XmlEdge {
  readonly src: string | undefined;
}

type LinkNode = Extract<Content, { type: "link" }>;

/** The address a nested tree names for itself, if any. */
const addressOf = (tree: FrTree): string | undefined => tree.frontmatter.displayUri;

/** The children of a content node, whatever the variant calls them. */
const childrenOf = (node: Content): readonly Content[] =>
  match(node)
    .with({ type: P.union("link", "html", "fr-simple", "fr-note", "unknown", "footnote") }, (n) => n.children)
    .with({ type: "comment" }, (n) => [...n.anchored, ...n.note])
    .with({ type: "resource" }, (n) => n.content)
    .with({ type: "tree" }, (n) => n.mainmatter)
    .otherwise(() => []);

/** The `fr:src` an element carries, under the name `parse.ts` gave it. */
const spanOf = (node: Content): string | undefined =>
  match(node)
    .with({ type: P.union("html", "tree") }, (n) => n.attrs["data-src"] ?? null)
    .with({ type: P.union("tex", "resource", "footnote", "comment", "link") }, (n) => n.src ?? null)
    .otherwise(() => null) ?? undefined;

/** Every `fr:src` in `nodes`, not descending into trees that have an address of their own. */
const contentSpans = (nodes: readonly Content[], out: string[] = []): string[] => {
  for (const node of nodes) {
    const src = spanOf(node);
    if (src !== undefined) out.push(src);
    if (node.type !== "tree" || addressOf(node) === undefined) {
      contentSpans(childrenOf(node), out);
    }
  }
  return out;
};

/**
 * Whether a nested tree with an address is an inline `\subtree[id]{…}` rather
 * than a transclusion. A subtree's element span is the whole `\subtree` call and
 * everything inside it was written inside that span; a transclusion's span is the
 * `\transclude` call, and the transcluded content was written elsewhere.
 */
const isInlineSubtree = (tree: FrTree): boolean => {
  const own = tree.attrs["data-src"];
  const span = own === undefined ? null : parseSourceSpan(own);
  if (span === null) return false;
  const inner = contentSpans(tree.mainmatter)
    .map(parseSourceSpan)
    .filter((s): s is NonNullable<typeof s> => s !== null);
  return (
    inner.length > 0 &&
    inner.every((s) => s.file === span.file && s.start >= span.start && s.end <= span.end)
  );
};

interface Walk {
  readonly owner: string;
  readonly out: XmlOccurrence[];
  /**
   * Whether links without an `fr:src` count. Forester writes none for the
   * parent link it puts into a subtree's title (`Course Notes > Period 1`):
   * nobody wrote it, so it is not an edge.
   */
  readonly generated: boolean;
  /**
   * Inside an `fr:link`, a `\ref` also writes an `fr:contextual-number` for the
   * same target: that is the link's number, not a second reference.
   */
  readonly inLink: boolean;
}

const refTo = (w: Walk, target: string | undefined): void => {
  if (target !== undefined && !w.inLink) w.out.push({ source: w.owner, target, type: "ref", src: undefined });
};

const walkLink = (node: LinkNode, w: Walk): void => {
  const written = w.generated || node.src !== undefined;
  if (node.linkType === "local" && node.displayUri !== undefined && written) {
    w.out.push({ source: w.owner, target: node.displayUri, type: "ref", src: node.src });
  }
  // A tree's title also carries its ancestors' titles, each behind a parent
  // link nobody wrote; links written inside an ancestor's title belong to that
  // ancestor, whose own page reports them.
  if (written) walkContent(node.children, { ...w, inLink: true });
};

const walkNested = (node: FrTree, w: Walk): void => {
  const addr = addressOf(node);
  const src = node.attrs["data-src"];
  if (addr === undefined) {
    walkTree(node, w);
  } else if (src !== undefined && !isInlineSubtree(node)) {
    w.out.push({ source: w.owner, target: addr, type: "transclude", src });
  }
};

function walkContent(nodes: readonly Content[], w: Walk): void {
  for (const node of nodes) {
    match(node)
      .with({ type: "link" }, (n) => { walkLink(n, w); })
      .with({ type: "ref" }, (n) => { refTo(w, n.uri); })
      .with({ type: "contextual-number" }, (n) => { refTo(w, n.displayUri); })
      .with({ type: "tree" }, (n) => { walkNested(n, w); })
      .with({ type: P.union("html", "fr-simple", "fr-note", "unknown", "footnote", "comment", "resource") }, (n) => {
        walkContent(childrenOf(n), w);
      })
      .otherwise(() => {});
  }
}

function walkTree(tree: FrTree, w: Walk): void {
  const fm = tree.frontmatter;
  walkContent(fm.title, { ...w, generated: false });
  for (const meta of fm.metas) walkContent(meta.children, w);
  walkContent(tree.mainmatter, w);
}

/**
 * Every (owner, target, type) occurrence in one page's XML, un-deduplicated;
 * self-links and targets that are not nodes (`isNode`) are left out, as the source
 * scan leaves them out.
 */
/** Every link and transclusion in a page, before any filter: what the graph-data stage caches per page. */
export const allOccurrencesInXml = (address: string, xml: string): readonly XmlOccurrence[] => {
  const out: XmlOccurrence[] = [];
  walkTree(parseTree(xml), { owner: address, out, generated: true, inLink: false });
  return out;
};

/** A page's edges to other trees of the graph: no self-links, and both ends graph nodes. */
const keep = (isNode: (id: string) => boolean) => (e: XmlEdge): boolean =>
  e.target !== e.source && isNode(e.target) && isNode(e.source);

export const occurrencesInXml = (
  address: string,
  xml: string,
  isNode: (id: string) => boolean,
): readonly XmlOccurrence[] => allOccurrencesInXml(address, xml).filter(keep(isNode));

/**
 * The graph's edges from each page's occurrences (`allOccurrencesInXml`, as
 * given or as cached), between the trees in `addresses` only, repeats merged.
 */
export const edgesFromOccurrences = (
  addresses: readonly string[],
  perPage: readonly (readonly XmlEdge[])[],
): readonly GraphEdge[] => {
  const ids = new Set(addresses);
  const isEdge = keep((id) => ids.has(id));
  return dedupeEdges(perPage.flatMap((page) => page.filter(isEdge).map(({ source, target, type }) => ({ source, target, type }))));
};

/** The graph's edges, read from each tree's evaluated XML (null: no page for it). */
export const edgesFromXml = async (
  addresses: readonly string[],
  readXml: (address: string) => Promise<string | null>,
): Promise<readonly GraphEdge[]> => {
  const perPage = await Promise.all(addresses.map(async (address) => {
    const xml = await readXml(address);
    return xml === null ? [] : allOccurrencesInXml(address, xml);
  }));
  return edgesFromOccurrences(addresses, perPage);
};
