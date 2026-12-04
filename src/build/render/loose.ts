/**
 * A tree's body with its loose inline content drawn as paragraphs (TASK-52).
 *
 * Forester takes inline content written straight in a tree's body or a subtree's, outside any `\p`
 * (`\strong{Consider #{A} …}` on its own), and places its nodes straight in the section. The page then had no
 * block for it: no paragraph spacing, and nothing the dev editors could hover, move or open. Each run of such
 * content is drawn inside one `p.loose` instead, whose `data-src` spans the run, from its first node's source to
 * its last's. That is the range of the "#loose" node the editor's own model groups the same run into
 * (src/build/prose/from-syntax.ts), so the paragraph editor and the block handles find it. The file is never
 * changed: no `\p` is written.
 *
 * Bare text cannot start or end such a run (forester refuses top-level text), so a run's edges are nodes with
 * spans of their own; a run whose edges have none, or name two files, is drawn as a paragraph without a span.
 */

import { h } from "hastscript";
import type { ElementContent } from "hast";
import type { Content } from "./ast";
import type { RenderContext } from "./context";
import { renderContent } from "./content";
import { formatSourceSpan, parseSourceSpan } from "../source-span";

/** HTML elements that are blocks of a tree's body; any other element is inline content. */
const BLOCK_TAGS = new Set([
  "p", "ol", "ul", "li", "pre", "blockquote", "figure", "figcaption", "table", "div", "hr", "section", "details",
  "aside", "nav", "dl", "h1", "h2", "h3", "h4", "h5", "h6",
]);

type Flow = "block" | "inline" | "neutral";

/** How `node` sits in a body: a block, inline content that starts or extends a run, or neither (white space, nothing drawn). */
const flowOf = (node: Content): Flow => {
  switch (node.type) {
    case "text": { return node.value.trim() === "" ? "neutral" : "inline"; }
    case "tex": { return node.display === "block" ? "block" : "inline"; }
    case "html": { return BLOCK_TAGS.has(node.tag) ? "block" : "inline"; }
    case "fr-simple": { return BLOCK_TAGS.has(node.tag) ? "block" : "inline"; }
    case "tree":
    case "resource": { return "block"; }
    case "source-path": { return "neutral"; }
    default: { return "inline"; }
  }
};

/** The source span `node` names, if any. */
const srcOf = (node: Content): string | undefined => {
  switch (node.type) {
    case "html": { return node.attrs["data-src"]; }
    case "tex":
    case "link":
    case "footnote":
    case "comment": { return node.src; }
    default: { return undefined; }
  }
};

/** The span from the start of `first`'s source to the end of `last`'s, when both have one in the same file. */
const runSpan = (first: Content, last: Content): string | undefined => {
  const [a, b] = [srcOf(first), srcOf(last)].map((s) => (s === undefined ? null : parseSourceSpan(s)));
  if (a == null || b == null || a.file !== b.file || b.end < a.start) return undefined;
  return formatSourceSpan({ file: a.file, start: a.start, end: b.end });
};

/**
 * `nodes` (a tree's mainmatter) as a list of blocks and of runs of loose inline content, each run from its first
 * inline node to its last; white space at a run's edges stays outside it.
 */
const looseRuns = (nodes: readonly Content[]): ({ readonly block: Content } | { readonly run: readonly Content[] })[] => {
  const out: ({ readonly block: Content } | { readonly run: readonly Content[] })[] = [];
  let run: Content[] = [];
  let trailing: Content[] = [];
  const flush = (): void => {
    if (run.length > 0) out.push({ run });
    for (const n of trailing) out.push({ block: n });
    run = [];
    trailing = [];
  };
  for (const node of nodes) {
    const flow = flowOf(node);
    if (flow === "inline") {
      run.push(...trailing, node);
      trailing = [];
    } else if (flow === "neutral" && run.length > 0) {
      trailing.push(node);
    } else {
      flush();
      out.push({ block: node });
    }
  }
  flush();
  return out;
};

/** A tree's body: its blocks as they are, each run of loose inline content in one `p.loose` spanning the run. */
export const renderBody = (nodes: readonly Content[], ctx: RenderContext): ElementContent[] =>
  looseRuns(nodes).flatMap((part) => {
    if ("block" in part) return renderContent([part.block], ctx);
    const src = runSpan(part.run[0]!, part.run.at(-1)!);
    return [h("p", { class: "loose", ...(src === undefined ? {} : { "data-src": src }) }, renderContent(part.run, ctx))];
  });
