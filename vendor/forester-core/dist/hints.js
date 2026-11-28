"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.transclusionHints = transclusionHints;
const links_js_1 = require("./links.js");
const taxa_js_1 = require("./taxa.js");
/**
 * A hint per transclusion, import and export in `text` (outside comments and verbatim
 * text) whose target has a title other than its address. None when the line carries a
 * `%` comment after the command: the author wrote their own note there. `abbreviations`
 * overrides the built-in taxon abbreviations, keyed by lower-case taxon.
 */
function transclusionHints(text, trees, abbreviations = {}) {
    const byId = new Map(trees.map(t => [t.uri, t]));
    const hints = [];
    for (const o of (0, links_js_1.linkOccurrences)(text, '', () => true, { selfLinks: true })) {
        if (o.type === 'ref') {
            continue;
        }
        const tree = byId.get(o.target);
        if (tree === undefined || tree.title === null || tree.title === o.target) {
            continue;
        }
        const offset = o.targetOffset + o.target.length + 1;
        const eol = text.indexOf('\n', offset);
        if (text.slice(offset, eol === -1 ? text.length : eol).includes('%')) {
            continue;
        }
        const label = tree.taxon === null
            ? `(${tree.title})`
            : `(${(0, taxa_js_1.taxonAbbreviation)(tree.taxon, abbreviations[tree.taxon.toLowerCase()])}: ${tree.title})`;
        hints.push({ offset, label });
    }
    return hints.sort((a, b) => a.offset - b.offset);
}
