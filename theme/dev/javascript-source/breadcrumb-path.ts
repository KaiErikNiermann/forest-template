/**
 * The whole path above a page, up to the forest's root (TASK-37.2, design A).
 *
 * A page's render knows only its direct parents (forester's Context section),
 * so the trail shows those. The full chain needs every tree's parents, which
 * the graph stage already writes forest-wide (graph/data.json, its "transclude"
 * edges). The trail's path control (a native <details>, rendered by
 * src/build/render/breadcrumb.ts with the data file's address and the page's
 * id) fetches that file the first time it is opened and lists every path from
 * a root down to the page, a long one with its middle folded into a "⋯" that
 * unfolds on a press. Nothing on first paint depends on it.
 */

export interface GraphNode {
  readonly id: string;
  readonly title: string;
}

export interface GraphEdge {
  readonly source: string;
  readonly target: string;
  readonly type: string;
}

export interface GraphData {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

/** At most this many paths are listed: a tree transcluded all over the forest would otherwise list them all. */
export const MAX_PATHS = 12;

/** Parents of each tree, from the transclusion edges, once each in the order the edges list them. */
export const parentMap = (data: GraphData): ReadonlyMap<string, readonly string[]> => {
  const parents = new Map<string, string[]>();
  for (const edge of data.edges) {
    if (edge.type !== "transclude" || edge.source === edge.target) continue;
    const list = parents.get(edge.target) ?? [];
    if (!list.includes(edge.source)) list.push(edge.source);
    parents.set(edge.target, list);
  }
  return parents;
};

/**
 * Every path from a root (a tree no other tree transcludes) down to `page`, as
 * ids from the root to `page`'s parent; shortest first, then in edge order. A
 * cycle is cut where it would revisit a tree, which then counts as that path's
 * top. Empty when `page` has no parent.
 */
export const pathsToRoot = (data: GraphData, page: string, limit = MAX_PATHS): string[][] => {
  const parents = parentMap(data);
  const paths: string[][] = [];
  // Depth-first from the page upwards; `chain` is the ancestors found so far, topmost first.
  const climb = (tree: string, chain: readonly string[]): void => {
    const up = (parents.get(tree) ?? []).filter((p) => p !== page && !chain.includes(p));
    if (up.length === 0) {
      if (chain.length > 0) paths.push([...chain]);
      return;
    }
    for (const parent of up) climb(parent, [parent, ...chain]);
  };
  climb(page, []);
  return paths
    .map((path, order) => ({ path, order }))
    .sort((a, b) => a.path.length - b.path.length || a.order - b.order)
    .slice(0, limit)
    .map(({ path }) => path);
};

/** A path's crumbs as shown: `keep` crumbs at each end stay and the middle is one fold, when that hides at least two. */
export const folded = <T>(crumbs: readonly T[], keep = 2): ({ readonly crumb: T } | { readonly fold: readonly T[] })[] => {
  if (crumbs.length <= 2 * keep + 1) return crumbs.map((crumb) => ({ crumb }));
  return [
    ...crumbs.slice(0, keep).map((crumb) => ({ crumb })),
    { fold: crumbs.slice(keep, -keep) },
    ...crumbs.slice(-keep).map((crumb) => ({ crumb })),
  ];
};

// ---- the control on the page ----

let graph: Promise<GraphData | null> | null = null;

/** The graph data, fetched once per page load; null when it cannot be had (it is then fetched again next time). */
const loadGraph = (url: string): Promise<GraphData | null> => {
  graph ??= fetch(url, { signal: AbortSignal.timeout(10_000) })
    .then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${String(r.status)}`);
      return (await r.json()) as GraphData;
    })
    .catch(() => { graph = null; return null; });
  return graph;
};

/** One crumb: a link to the tree, its title the text and the tooltip. */
const crumbLink = (base: string, id: string, titles: ReadonlyMap<string, string>): HTMLAnchorElement => {
  const a = document.createElement("a");
  a.href = `${base}${id}/`;
  a.textContent = titles.get(id) ?? id;
  a.title = a.textContent;
  a.className = "breadcrumb-path-crumb";
  return a;
};

/** A row: the path's crumbs, the middle folded when long, then the page itself, joined by the trail's own separator. */
const pathRow = (path: readonly string[], here: Node, sep: Node, base: string, titles: ReadonlyMap<string, string>): HTMLLIElement => {
  const li = document.createElement("li");
  const parts: Node[] = folded(path).map((item) => {
    if ("crumb" in item) return crumbLink(base, item.crumb, titles);
    const fold = document.createElement("button");
    fold.type = "button";
    fold.className = "breadcrumb-path-fold";
    fold.textContent = "⋯";
    fold.title = item.fold.map((id) => titles.get(id) ?? id).join(" › ");
    fold.setAttribute("aria-label", `Show ${String(item.fold.length)} more: ${fold.title}`);
    fold.addEventListener("click", () => {
      const shown = item.fold.flatMap((id, i) => (i === 0 ? [crumbLink(base, id, titles)] : [sep.cloneNode(true), crumbLink(base, id, titles)]));
      fold.replaceWith(...shown);
    });
    return fold;
  });
  li.append(...[...parts, here.cloneNode(true)].flatMap((node, i) => (i === 0 ? [node] : [sep.cloneNode(true), node])));
  return li;
};

/** Fill the control's list from the graph data, once. */
const fill = async (control: HTMLDetailsElement, nav: HTMLElement): Promise<void> => {
  const list = control.querySelector<HTMLElement>(".breadcrumb-list");
  const { graphUrl, tree, base } = nav.dataset;
  if (list === null || graphUrl === undefined || tree === undefined || base === undefined || control.dataset["filled"] === "true") return;
  control.setAttribute("aria-busy", "true");
  const data = await loadGraph(graphUrl);
  control.removeAttribute("aria-busy");
  if (data === null) {
    list.replaceChildren(Object.assign(document.createElement("li"), { textContent: "The forest's links could not be loaded." }));
    return;
  }
  const titles = new Map(data.nodes.map((n) => [n.id, n.title]));
  const paths = pathsToRoot(data, tree);
  const sep = nav.querySelector(".breadcrumb-sep-box")?.cloneNode(true) ?? document.createTextNode(" › ");
  const here = Object.assign(document.createElement("span"), { className: "breadcrumb-path-here", textContent: titles.get(tree) ?? tree });
  list.replaceChildren(...(paths.length === 0
    ? [Object.assign(document.createElement("li"), { textContent: "No tree includes this page." })]
    : paths.map((path) => pathRow(path, here, sep, base, titles))));
  control.dataset["filled"] = "true";
};

/** Wire the trail's path control on this page: filled when first opened, closed on Escape or a press outside it. */
export const setupBreadcrumbPath = (): void => {
  const nav = document.querySelector<HTMLElement>("nav.breadcrumb[data-graph-url]");
  const control = nav?.querySelector<HTMLDetailsElement>("details.breadcrumb-path") ?? null;
  if (nav == null || control === null || control.dataset["wired"] === "true") return;
  control.dataset["wired"] = "true";
  control.addEventListener("toggle", () => { if (control.open) void fill(control, nav); });
  document.addEventListener("pointerdown", (e) => { if (control.open && !control.contains(e.target as Node)) control.open = false; });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !control.open) return;
    control.open = false;
    control.querySelector("summary")?.focus();
  });
};
