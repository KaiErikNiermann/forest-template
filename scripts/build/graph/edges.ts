/**
 * graph/edges.ts — link extraction for the forest graph view, attributed to the
 * tree that actually contains each link.
 *
 * The vendored extractor (vendor/graph-view/extract) derives a node's links by
 * reading its `sourcePath`. But a .tree file holds many trees: every inline
 * `\subtree[id]{…}` is a node of its own with the *same* sourcePath. So every
 * subtree of a file inherits every link anywhere in that file — a file with
 * dozens of them multiplies its links by dozens — and every repeat mention
 * becomes another parallel edge. Measured on a ~750-node forest: 1.5k real
 * links became 49,726 edges and a 4.2 MB data.json, one SVG <line> per edge
 * (plus four attribute writes per line per simulation tick, and three class
 * updates per line on every node hover). That is what takes the browser tab
 * down.
 *
 * This re-derives the edges from the same sources with a brace-aware scan that
 * knows where each subtree starts and ends, so a link belongs to the innermost
 * subtree enclosing it, and collapses repeats into a single edge carrying a
 * `weight`. That scan lives in ../tree-scan.ts, shared with source-links.
 *
 * The link patterns are kept identical to the vendored extractor's, so this
 * changes *which node* an edge is attributed to — never what counts as a link.
 */

import { scanSource, ownerAt, fileIdOf } from "../tree-scan";

export type EdgeType = "transclude" | "import" | "export" | "ref";

/** The fields of a graph node this module needs (`forester query all` output). */
export interface SourceNode {
  readonly id: string;
  readonly sourcePath: string;
}

export interface GraphEdge {
  readonly source: string;
  readonly target: string;
  readonly type: EdgeType;
  /** Occurrences collapsed into this edge (a tree may cite another 24 times). */
  readonly weight: number;
}

/** Same set, same order, as vendor/graph-view/extract. */
const LINK_PATTERNS: readonly (readonly [RegExp, EdgeType])[] = [
  [/\\transclude\{([^}]+)\}/g, "transclude"],
  [/\\import\{([^}]+)\}/g, "import"],
  [/\\export\{([^}]+)\}/g, "export"],
  [/\\ref\{([^}]+)\}/g, "ref"],
  [/\[[^[]*\]\(([^)]+)\)/g, "ref"],
  [/\[\[([^\]]+)\]\]/g, "ref"],
];

/** Every (owner, target, type) occurrence in one tree file, un-deduplicated. */
export const edgesInSource = (
  source: string,
  fileId: string,
  isNode: (id: string) => boolean,
): readonly Omit<GraphEdge, "weight">[] => {
  const { masked, spans } = scanSource(source, fileId);
  const out: Omit<GraphEdge, "weight">[] = [];
  for (const [pattern, type] of LINK_PATTERNS) {
    for (const m of masked.matchAll(pattern)) {
      const target = m[1];
      if (target === undefined || !isNode(target)) continue;
      const owner = ownerAt(spans, m.index, fileId);
      if (owner === target || !isNode(owner)) continue;
      out.push({ source: owner, target, type });
    }
  }
  return out;
};

/** Collapse repeats into one weighted edge; sorted, so the output is stable. */
export const dedupeEdges = (edges: readonly Omit<GraphEdge, "weight">[]): readonly GraphEdge[] => {
  const counts = new Map<string, GraphEdge>();
  for (const e of edges) {
    const key = `${e.source} ${e.target} ${e.type}`;
    const seen = counts.get(key);
    counts.set(key, seen ? { ...seen, weight: seen.weight + 1 } : { ...e, weight: 1 });
  }
  return [...counts.values()].sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      a.target.localeCompare(b.target) ||
      a.type.localeCompare(b.type),
  );
};

/**
 * Re-derive the whole edge set. `readSource` is injected so the stage can use
 * the build's fs wrapper and the tests can stay in memory.
 */
export const attributeEdges = async (
  nodes: readonly SourceNode[],
  readSource: (path: string) => Promise<string>,
): Promise<readonly GraphEdge[]> => {
  const ids = new Set(nodes.map((n) => n.id));
  // Many nodes share one file — that sharing is the bug being fixed here, and
  // it also means the file only needs reading (and scanning) once.
  const files = new Map<string, string>();
  for (const n of nodes) if (n.sourcePath) files.set(n.sourcePath, fileIdOf(n.sourcePath));

  const perFile = await Promise.all(
    [...files].map(async ([sourcePath, fileId]) => {
      try {
        return edgesInSource(await readSource(sourcePath), fileId, (id) => ids.has(id));
      } catch {
        return []; // an unreadable source contributes no edges, never a failed build
      }
    }),
  );
  return dedupeEdges(perFile.flat());
};
