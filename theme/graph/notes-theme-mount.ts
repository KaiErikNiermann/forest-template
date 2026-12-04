/**
 * Entry-point script for /notes/graph/. Bundled by the `graph-page` stage
 * into `output/notes/graph/notes-theme-mount.js`.
 *
 * Responsibilities:
 *   - fetch graph data,
 *   - read `?focus=` from the URL,
 *   - build the notes-site Theme,
 *   - call `ForesterGraphView.mountGraph(...)`,
 *   - on theme toggle, call `handle.setTheme(...)`.
 */
import { focusNode } from "./focus";
import { buildNotesTheme, detectMode } from "./notes-theme";

declare global {
  interface Window {
    ForesterGraphView: {
      mountGraph: (opts: unknown) => {
        update: (data: unknown) => void;
        setTheme: (theme: unknown) => void;
        setFocus: (id: string | null) => void;
        destroy: () => void;
      };
    };
  }
}

/**
 * Hard ceiling on rendered edges — a safety valve, not a feature.
 *
 * The renderer puts one SVG <line> (with an arrow marker) on the page per edge,
 * rewrites four attributes on every one of them each simulation tick, and walks
 * the whole set three times on every node hover. That cost is linear and it has
 * already killed this page once: a mis-attributed extraction produced 49,726
 * edges for ~750 nodes and the tab OOMed on load. Measured on that forest once
 * fixed, ~1.5k edges mounts in 29ms with 4k DOM elements, 25k mounts in 117ms
 * with 27k DOM elements, and the renderer process grows ~5KB per edge on top of
 * a ~350MB floor. 12k keeps the page inside the range that measured comfortable
 * no matter how a forest grows (see the graph-data build stage, which is what
 * keeps the count honest).
 *
 * If it ever engages, the highest-weight edges — the links a tree actually
 * leans on — survive, and the page says so rather than quietly lying.
 */
const MAX_EDGES = 12_000;

interface WeightedEdge {
  readonly weight?: number;
}

interface GraphPayload {
  readonly nodes: readonly unknown[];
  readonly edges: readonly WeightedEdge[];
}

const isGraphPayload = (value: unknown): value is GraphPayload =>
  typeof value === "object" && value !== null &&
  Array.isArray((value as { nodes?: unknown }).nodes) &&
  Array.isArray((value as { edges?: unknown }).edges);

const capEdges = (data: unknown): unknown => {
  if (!isGraphPayload(data) || data.edges.length <= MAX_EDGES) return data;
  const kept = [...data.edges]
    .sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1))
    .slice(0, MAX_EDGES);
  // eslint-disable-next-line no-console
  console.warn(
    `graph: ${data.edges.length} edges exceeds the ${MAX_EDGES} render cap — ` +
      `showing the ${MAX_EDGES} heaviest. Check the graph-data build stage.`,
  );
  return { ...data, edges: kept };
};

const main = async (): Promise<void> => {
  const root = document.getElementById("graph-root");
  if (!root) throw new Error("graph-root container not found");

  const url = new URL(window.location.href);
  const focus = url.searchParams.get("focus") ?? undefined;

  const res = await fetch("data.json");
  if (!res.ok) throw new Error(`failed to load data.json: ${res.status}`);
  const data: unknown = capEdges(await res.json());

  // Sync the page's body[data-theme] with the saved preference from the rest of the site.
  const stored = (() => {
    try {
      const s = localStorage.getItem("forester-theme");
      return s === "dark" || s === "light" ? s : null;
    } catch {
      return null;
    }
  })();
  document.body.setAttribute("data-theme", stored ?? "dark");

  const handle = window.ForesterGraphView.mountGraph({
    container: root,
    data,
    theme: buildNotesTheme(detectMode()),
    focus,
    onNodeClick: (node: { id: string }) => {
      // The dev server's split view keeps the click in the split (it cancels the event); anywhere else it opens the tree.
      const proceed = window.dispatchEvent(new CustomEvent("forester:graph-node-click", { cancelable: true, detail: { tree: node.id } }));
      if (proceed) window.location.href = `/notes/${node.id}/`;
    },
  });

  // The renderer highlights `focus` but does not mark or centre it (focus.ts).
  if (focus !== undefined) focusNode(root, focus);

  // Re-skin when the site's theme toggles. We listen on a `data-theme`
  // mutation rather than the toggle button so it works regardless of how
  // the theme is changed.
  const observer = new MutationObserver(() => {
    handle.setTheme(buildNotesTheme(detectMode()));
  });
  observer.observe(document.body, { attributes: true, attributeFilter: ["data-theme"] });
};

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  document.body.innerHTML += `<pre style="position:fixed;bottom:8px;left:16px;color:#f88">graph view error: ${message}</pre>`;
  // eslint-disable-next-line no-console
  console.error(err);
});
