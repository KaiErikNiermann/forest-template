/**
 * breadcrumb.ts — the one-line trail above a page's title: the trees that
 * transclude it, then the page itself (TASK-37).
 *
 * Forester lists those trees in the backmatter section titled "Context", one
 * nested tree per parent whose frontmatter carries its route and title. A tree
 * with no parent, and the forest's root, get nothing.
 *
 * The trail is one line whatever its parents are like (TASK-37.1): the first
 * parent is a link, and with several, a "+N" chip opens a list of all of them
 * (a native <details>, so it opens by keyboard and before any script, and its
 * list may wrap long titles and scroll when there are many). A long title is cut
 * with an ellipsis and keeps its whole text as the tooltip; the chip never
 * shrinks. A tiny inline script, there only when there are several parents,
 * shows the one the reader came from (a same-origin referrer) as the link and
 * closes the list on Escape or a press outside it. It runs as the parser
 * reaches it, so the link is settled before first paint.
 */
import { h } from "hastscript";
import type { Element, ElementContent } from "hast";
import type { FrTree } from "./ast";
import type { RenderContext } from "./context";
import { renderContent } from "./content";
import { CHEVRON_RIGHT_ICON } from "./icons";

const CONTEXT_TITLE = "Context";

/**
 * With several parents: the one the reader came from becomes the trail's link (its list entry is marked
 * current), and the list closes on Escape or a press outside it. Any failure leaves the first parent.
 */
const SCRIPT = String.raw`(()=>{try{
var nav=document.currentScript.parentElement,more=nav.querySelector("details.breadcrumb-more"),link=nav.querySelector(".breadcrumb-parent");
var strip=p=>p.replace(/\/+$/,"");
var from=document.referrer?new URL(document.referrer):null;
if(from&&from.origin===location.origin){for(var a of more.querySelectorAll("li > a")){
if(strip(a.pathname)===strip(from.pathname)){
for(var p;(p=link.previousElementSibling)&&!p.matches("details.breadcrumb-path");)p.remove();
for(var c of [...a.parentElement.children].filter(c=>c!==a))link.before(c.cloneNode(true));
link.href=a.href;link.title=a.title;link.replaceChildren(...[...a.childNodes].map(n=>n.cloneNode(true)));break}}}
document.addEventListener("pointerdown",e=>{if(more.open&&!more.contains(e.target))more.open=false});
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&more.open){more.open=false;more.querySelector("summary").focus()}});
}catch(e){}})()`;

interface Parent {
  readonly route: string;
  readonly tree: FrTree;
}

/** The trees that transclude `root`, once each, in the order forester lists them. */
const parentsOf = (root: FrTree): Parent[] => {
  const context = root.backmatter.find((n): n is FrTree => n.type === "tree" && n.frontmatter.titleText === CONTEXT_TITLE);
  if (context === undefined) return [];
  const seen = new Set<string>();
  const parents: Parent[] = [];
  for (const node of context.mainmatter) {
    if (node.type !== "tree") continue;
    const route = node.frontmatter.route;
    if (route === undefined || seen.has(route)) continue;
    seen.add(route);
    parents.push({ route, tree: node });
  }
  return parents;
};

/** The plain text of rendered content, for a tooltip that shows a title cut short. */
const textOf = (nodes: readonly ElementContent[]): string =>
  nodes.map((n) => (n.type === "text" ? n.value : ("children" in n ? textOf(n.children) : ""))).join("").replaceAll(/\s+/g, " ").trim();

/**
 * Content with every link in it unwrapped to its text. A title may hold links of its own: forester titles a
 * subtree written inside another as "<link to the outer tree> › Period 1" (007a, in 0002.tree), and an <a>
 * inside the parent's <a> is invalid HTML: the parser closes the outer link at the inner one, so the trail
 * fell apart into loose pieces on several lines (seen 2026-12-01 on 0003).
 */
const unlinked = (nodes: readonly ElementContent[]): ElementContent[] =>
  nodes.flatMap((n): ElementContent[] => {
    if (n.type !== "element") return [n];
    const children = unlinked(n.children);
    return n.tagName === "a" ? children : [{ ...n, children }];
  });

/** Forester's own separator inside a subtree's title, between its ancestors' titles and its own. */
const TITLE_SEPARATOR = "\u203A";

/**
 * A title cut at forester's "›" separators, the pieces trimmed and the empty ones dropped. Only a top-level
 * text "›" separates: a title's own ">" (or a "›" inside a link or formula) stays part of its piece.
 */
const titleSegments = (nodes: readonly ElementContent[]): ElementContent[][] => {
  const segments: ElementContent[][] = [[]];
  for (const n of nodes) {
    if (n.type !== "text" || !n.value.includes(TITLE_SEPARATOR)) {
      segments.at(-1)?.push(n);
      continue;
    }
    for (const [i, piece] of n.value.split(TITLE_SEPARATOR).entries()) {
      if (i > 0) segments.push([]);
      segments.at(-1)?.push({ type: "text", value: piece });
    }
  }
  return segments
    .map((seg) => seg.filter((n) => n.type !== "text" || n.value.trim() !== "").map((n, i, all) => {
      if (n.type !== "text") return n;
      return { ...n, value: i === 0 ? n.value.trimStart() : (i === all.length - 1 ? n.value.trimEnd() : n.value) };
    }))
    .filter((seg) => seg.length > 0);
};

/** The href of the first link in `nodes`, if any. */
const firstHref = (nodes: readonly ElementContent[]): string | undefined => {
  for (const n of nodes) {
    if (n.type !== "element") continue;
    const href = n.tagName === "a" ? n.properties["href"] : firstHref(n.children);
    if (typeof href === "string") return href;
  }
  return undefined;
};

/** One crumb: a link to `href` (a plain span when there is none) holding `title` with its links unwrapped. */
const crumb = (href: string | undefined, title: readonly ElementContent[], className?: string): Element => {
  const body = unlinked(title);
  const props = { title: textOf(body), ...(className === undefined ? {} : { class: className }) };
  return href === undefined ? h("span", props, body) : h("a", { href, ...props }, body);
};

/** The one separator between any two crumbs. */
const separator = (): Element => h("span", { class: "breadcrumb-sep-box", "aria-hidden": "true" }, [CHEVRON_RIGHT_ICON]);

/** A parent's title split at forester's "›": the crumbs of its ancestors (each followed by a separator) and its own title. */
interface ParentParts {
  readonly ancestors: Element[];
  readonly own: ElementContent[];
}

/**
 * A subtree's title is its ancestors' titles and its own joined by forester's "›" ("Course Notes › Period 1"),
 * which would draw a second kind of separator beside the trail's chevron. Each piece becomes a crumb of its own
 * instead, joined by the trail's one separator: the ancestors link to the tree their title linked to, the last
 * piece is the parent itself.
 */
const partsOf = (parent: Parent, ctx: RenderContext, className?: string): ParentParts => {
  const segments = titleSegments(renderContent(parent.tree.frontmatter.title, ctx));
  const own = segments.pop() ?? [];
  return { ancestors: segments.flatMap((seg) => [crumb(firstHref(seg), seg, className), separator()]), own };
};

/** The parent's own title as a link to it. */
const parentLink = (parent: Parent, own: readonly ElementContent[], className?: string): Element =>
  crumb(parent.route, own, className);

/**
 * The control that shows the whole path up to the forest's root (TASK-37.2): a native <details> whose list
 * the page script (theme/dev/javascript-source/breadcrumb-path.ts) fills from the graph data the first time
 * it is opened. Nothing on first paint depends on it.
 */
const pathControl = (): Element => h("details", { class: "breadcrumb-path" }, [
  h("summary", { "aria-label": "The whole path to the forest's root", title: "Show the whole path" }, "\u22EF"),
  h("ul", { class: "breadcrumb-list" }, [h("li", "Loading\u2026")]),
]);

/** The trail for the page `root`, or null when it has no parent to go up to. */
export const renderBreadcrumb = (root: FrTree, ctx: RenderContext): Element | null => {
  if (root.attrs["root"] === "true") return null;
  const parents = parentsOf(root);
  const [first] = parents;
  if (first === undefined) return null;
  const here = renderContent(root.frontmatter.title, ctx);
  const firstParts = partsOf(first, ctx, "breadcrumb-ancestor");
  const more = parents.length > 1
    ? [h("details", { class: "breadcrumb-more" }, [
      h("summary", { "aria-label": `All ${String(parents.length)} trees that include this page`, title: `Included in ${String(parents.length)} trees` }, `+${String(parents.length - 1)}`),
      h("ul", { class: "breadcrumb-list" }, parents.map((p) => {
        const { ancestors, own } = partsOf(p, ctx, "breadcrumb-ancestor");
        return h("li", [...ancestors, parentLink(p, own)]);
      })),
    ])]
    : [];
  const tree = root.frontmatter.displayUri ?? root.frontmatter.uri;
  const path = tree === undefined ? {} : { "data-graph-url": `${ctx.baseUrl}graph/data.json`, "data-tree": tree, "data-base": ctx.baseUrl };
  return h("nav", { class: "breadcrumb", "aria-label": "Breadcrumb", ...path }, [
    ...(tree === undefined ? [] : [pathControl(), separator()]),
    ...firstParts.ancestors,
    parentLink(first, firstParts.own, "breadcrumb-parent"),
    ...more,
    separator(),
    h("span", { class: "breadcrumb-here", "aria-current": "page", title: textOf(here) }, here),
    ...(parents.length > 1 ? [h("script", [{ type: "text", value: SCRIPT }])] : []),
  ]);
};
