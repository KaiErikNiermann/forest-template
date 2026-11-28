/**
 * Link extraction for the forest graph, attributed to the tree that actually
 * contains each link. Used by the VS Code extension's graph (forester-graph) and the
 * notes forest's build.
 *
 * Deriving a node's links from its whole `sourcePath` (what forester-graph did) goes
 * wrong, because a .tree file holds many trees: every inline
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
 * `weight`. That scan is tree-scan.ts.
 *
 * Comments and verbatim text (raw groups, `\startverb`, fences) are masked first, so
 * a commented-out link is no edge.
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
/** One link in a tree file: the tree containing it, its target, its form, and where it is. */
export interface LinkOccurrence {
    readonly source: string;
    readonly target: string;
    readonly type: EdgeType;
    /** Offset of the link's first character in the file. */
    readonly offset: number;
    /** Offset of the target address itself, where a rename rewrites it. */
    readonly targetOffset: number;
}
/**
 * Every link in one tree file whose target and owner are nodes (`isNode`), in
 * pattern then source order, outside comments and verbatim text, attributed to the
 * innermost tree containing it. Self-links are left out unless `selfLinks` asks for them.
 */
export declare const linkOccurrences: (source: string, fileId: string, isNode: (id: string) => boolean, opts?: {
    readonly selfLinks?: boolean;
}) => readonly LinkOccurrence[];
/** Every (owner, target, type) occurrence in one tree file, un-deduplicated. */
export declare const edgesInSource: (source: string, fileId: string, isNode: (id: string) => boolean) => readonly Omit<GraphEdge, "weight">[];
/** Collapse repeats into one weighted edge; sorted, so the output is stable. */
export declare const dedupeEdges: (edges: readonly Omit<GraphEdge, "weight">[]) => readonly GraphEdge[];
/**
 * Re-derive the whole edge set. `readSource` is injected so the stage can use
 * the build's fs wrapper and the tests can stay in memory.
 */
export declare const attributeEdges: (nodes: readonly SourceNode[], readSource: (path: string) => Promise<string>) => Promise<readonly GraphEdge[]>;
