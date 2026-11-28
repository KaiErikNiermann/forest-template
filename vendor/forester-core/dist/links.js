"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.attributeEdges = exports.dedupeEdges = exports.edgesInSource = exports.linkOccurrences = void 0;
const tree_scan_js_1 = require("./tree-scan.js");
/** The link forms: `\\transclude`, `\\import`, `\\export`, `\\ref`, `[text](addr)` and `[[addr]]`. */
const LINK_PATTERNS = [
    [/\\transclude\{([^}]+)\}/dg, "transclude"],
    [/\\import\{([^}]+)\}/dg, "import"],
    [/\\export\{([^}]+)\}/dg, "export"],
    [/\\ref\{([^}]+)\}/dg, "ref"],
    [/\[[^[]*\]\(([^)]+)\)/dg, "ref"],
    [/\[\[([^\]]+)\]\]/dg, "ref"],
];
/**
 * Every link in one tree file whose target and owner are nodes (`isNode`), in
 * pattern then source order, outside comments and verbatim text, attributed to the
 * innermost tree containing it. Self-links are left out unless `selfLinks` asks for them.
 */
const linkOccurrences = (source, fileId, isNode, opts = {}) => {
    const { masked, spans } = (0, tree_scan_js_1.scanSource)(source, fileId);
    const out = [];
    for (const [pattern, type] of LINK_PATTERNS) {
        for (const m of masked.matchAll(pattern)) {
            const target = m[1];
            if (target === undefined || !isNode(target)) {
                continue;
            }
            const owner = (0, tree_scan_js_1.ownerAt)(spans, m.index, fileId);
            if ((owner === target && opts.selfLinks !== true) || !isNode(owner)) {
                continue;
            }
            out.push({ source: owner, target, type, offset: m.index, targetOffset: m.indices[1][0] });
        }
    }
    return out;
};
exports.linkOccurrences = linkOccurrences;
/** Every (owner, target, type) occurrence in one tree file, un-deduplicated. */
const edgesInSource = (source, fileId, isNode) => (0, exports.linkOccurrences)(source, fileId, isNode).map(({ source: from, target, type }) => ({ source: from, target, type }));
exports.edgesInSource = edgesInSource;
/** Collapse repeats into one weighted edge; sorted, so the output is stable. */
const dedupeEdges = (edges) => {
    const counts = new Map();
    for (const e of edges) {
        const key = `${e.source} ${e.target} ${e.type}`;
        const seen = counts.get(key);
        counts.set(key, seen ? { ...seen, weight: seen.weight + 1 } : { ...e, weight: 1 });
    }
    return [...counts.values()].sort((a, b) => a.source.localeCompare(b.source) ||
        a.target.localeCompare(b.target) ||
        a.type.localeCompare(b.type));
};
exports.dedupeEdges = dedupeEdges;
/**
 * Re-derive the whole edge set. `readSource` is injected so the stage can use
 * the build's fs wrapper and the tests can stay in memory.
 */
const attributeEdges = async (nodes, readSource) => {
    const ids = new Set(nodes.map((n) => n.id));
    // Many nodes share one file — that sharing is the bug being fixed here, and
    // it also means the file only needs reading (and scanning) once.
    const files = new Map();
    for (const n of nodes) {
        if (n.sourcePath) {
            files.set(n.sourcePath, (0, tree_scan_js_1.fileIdOf)(n.sourcePath));
        }
    }
    const perFile = await Promise.all([...files].map(async ([sourcePath, fileId]) => {
        try {
            return (0, exports.edgesInSource)(await readSource(sourcePath), fileId, (id) => ids.has(id));
        }
        catch {
            return []; // an unreadable source contributes no edges, never a failed build
        }
    }));
    return (0, exports.dedupeEdges)(perFile.flat());
};
exports.attributeEdges = attributeEdges;
