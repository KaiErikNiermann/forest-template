"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BUILTIN_PARAMS = exports.INLAY_SUPPRESSED_COMMANDS = exports.DEFAULT_META_KEYS = exports.DEFAULT_TAXONS = void 0;
/** Common taxon names; the workspace's own taxons are merged in at resolve time. */
exports.DEFAULT_TAXONS = [
    'Definition', 'Theorem', 'Lemma', 'Proposition', 'Corollary', 'Example',
    'Remark', 'Note', 'Proof', 'Construction', 'Conjecture', 'Exercise',
    'Problem', 'Solution', 'Reference', 'Person', 'Institution',
];
/**
 * Meta keys the forester compiler's own renderers treat specially (frontmatter
 * lines, links, and the three `false`/`lang` switches) — everything else a forest
 * uses is discovered from the forest itself, since nothing declares meta keys.
 * Source: lib/frontend/Htmx_frontmatter.ml and bin/forester/theme/{metadata,tree}.xsl.
 * Ordered by how often they are hand-written rather than machine-generated.
 */
exports.DEFAULT_META_KEYS = [
    'external', 'position', 'institution', 'venue', 'source', 'doi', 'orcid',
    'slides', 'video', 'bibtex', 'author', 'toc', 'lang',
];
/**
 * Commands whose builtin parameter list drives completion and hover but NOT the
 * parameter-name inlay hints. `\meta{key}{value}` names its own slots, so labelling
 * them would only add noise to every frontmatter line in a forest. A project
 * `%! sig` for the same command overrides this and restores the hints.
 */
exports.INLAY_SUPPRESSED_COMMANDS = new Set(['\\meta']);
const treeId = (name) => [{ name, optional: false, kind: { tag: 'dynamic', source: 'tree-id' } }];
/** Builtin command → its parameters (first brace arg first), keyed with backslash. */
exports.BUILTIN_PARAMS = new Map([
    ['\\taxon', [{ name: 'taxon', optional: false, kind: { tag: 'dynamic', source: 'taxon' } }]],
    ['\\meta', [
            { name: 'key', optional: false, kind: { tag: 'dynamic', source: 'meta-key' } },
            { name: 'value', optional: false, kind: { tag: 'content' } },
        ]],
    ['\\transclude', treeId('tree-id')],
    ['\\ref', treeId('tree-id')],
    ['\\import', treeId('tree-id')],
    ['\\export', treeId('tree-id')],
]);
