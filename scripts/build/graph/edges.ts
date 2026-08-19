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
 * `weight`.
 *
 * The link patterns are kept identical to the vendored extractor's, so this
 * changes *which node* an edge is attributed to — never what counts as a link.
 */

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

const SUBTREE_OPEN = /\\subtree\s*\[\s*([^\]\s]+)\s*\]\s*\{/y;
const START_VERB = String.raw`\startverb`;
const STOP_VERB = String.raw`\stopverb`;

/** Half-open `[start, end)` of the source owned by one tree. */
interface OwnerSpan {
  readonly start: number;
  readonly end: number;
  readonly owner: string;
}

interface Scan {
  /** `source` with comments and verbatim bodies blanked, offsets preserved. */
  readonly masked: string;
  /** Ownership spans in ascending, non-overlapping offset order. */
  readonly spans: readonly OwnerSpan[];
}

/**
 * One pass over a tree file: track brace depth to find each `\subtree[id]{…}`
 * body, and blank out everything a link cannot legitimately live in.
 *
 * Blanking rather than deleting keeps every offset equal to the original, so the
 * link regexes can run over the whole file and still be located in a span. What
 * gets blanked must also not count as structure: a `{` inside a comment or a
 * `\startverb` body would otherwise shift the depth and hand the rest of the
 * file to the wrong owner.
 */
const scanSource = (source: string, fileId: string): Scan => {
  const spans: OwnerSpan[] = [];
  const blanks: (readonly [number, number])[] = [];
  const stack: { readonly id: string; readonly depth: number }[] = [];
  let depth = 0;
  let spanStart = 0;

  const closeSpan = (at: number): void => {
    if (at > spanStart) spans.push({ start: spanStart, end: at, owner: stack.at(-1)?.id ?? fileId });
    spanStart = at;
  };

  /** `%` … EOL, or a `\startverb` … `\stopverb` body: blank it, skip past it. */
  const skipBlanked = (from: number, terminator: string, keepTerminator: boolean): number => {
    const hit = source.indexOf(terminator, from + 1);
    const end = hit === -1 ? source.length : hit + (keepTerminator ? terminator.length : 0);
    blanks.push([from, end]);
    return end;
  };

  /** Everything starting with `\`: an escape, a verbatim block, a subtree, or a plain command. */
  const atBackslash = (from: number): number => {
    const next = source[from + 1];
    // `\{`, `\}`, `\%`, `\\` — escaped, so neither structure nor comment start.
    if (next === "{" || next === "}" || next === "%" || next === "\\") return from + 2;
    if (source.startsWith(START_VERB, from)) return skipBlanked(from, STOP_VERB, true);
    SUBTREE_OPEN.lastIndex = from;
    const open = SUBTREE_OPEN.exec(source);
    if (!open) return from + 2; // any other command: consume its first char too
    closeSpan(SUBTREE_OPEN.lastIndex); // the header itself belongs to the parent
    stack.push({ id: open[1]!, depth });
    depth += 1;
    return SUBTREE_OPEN.lastIndex;
  };

  const atCloseBrace = (from: number): number => {
    depth -= 1;
    if (stack.at(-1)?.depth === depth) {
      closeSpan(from);
      stack.pop();
      spanStart = from + 1;
    }
    return from + 1;
  };

  let i = 0;
  while (i < source.length) {
    switch (source[i]) {
    case "\\": { i = atBackslash(i); break; }
    case "%": { i = skipBlanked(i, "\n", false); break; }
    case "{": { depth += 1; i += 1; break; }
    case "}": { i = atCloseBrace(i); break; }
    default: { i += 1; }
    }
  }
  closeSpan(source.length);

  // Build the masked copy in one pass over the blanked ranges. Newlines survive
  // so nothing that was on two lines becomes matchable as one.
  let masked = "";
  let cursor = 0;
  for (const [from, to] of blanks) {
    masked += source.slice(cursor, from) + source.slice(from, to).replaceAll(/[^\n]/g, " ");
    cursor = to;
  }
  return { masked: masked + source.slice(cursor), spans };
};

/** Owner of `offset`; binary search over the ascending spans. */
const ownerAt = (spans: readonly OwnerSpan[], offset: number, fallback: string): string => {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = spans[mid]!;
    if (offset < s.start) hi = mid - 1;
    else if (offset >= s.end) lo = mid + 1;
    else return s.owner;
  }
  return fallback;
};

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

/** A file tree's address is its basename — `trees/00FK.tree` → `00FK`. */
const fileIdOf = (sourcePath: string): string =>
  sourcePath.replace(/^.*[/\\]/, "").replace(/\.tree$/, "");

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
