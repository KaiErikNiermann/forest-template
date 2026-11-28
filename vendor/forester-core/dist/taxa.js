"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.taxaIn = taxaIn;
exports.rankTaxa = rankTaxa;
/**
 * The taxa offered for `\taxon{…}`: the ones a forest already uses, most used first,
 * then the common defaults no tree uses yet. Hosts collect the forest's taxa their
 * own way (a forest query, a scan of the tree sources) and rank them here, so every
 * editor offers them in the same order.
 */
const command_metadata_js_1 = require("./command-metadata.js");
/** A `\taxon{…}` written as one plain braced argument. */
const TAXON_RE = /\\taxon\s*\{([^{}\n]*)\}/g;
/** Every plain `\taxon{…}` value in `source`, trimmed, in order. */
function taxaIn(source) {
    return [...source.matchAll(TAXON_RE)].map(m => m[1].trim()).filter(t => t !== '');
}
/**
 * `taxa` (one entry per use, repeats allowed) ranked by use count, ties by name,
 * then the `defaults` that none of them names.
 */
function rankTaxa(taxa, defaults = command_metadata_js_1.DEFAULT_TAXONS) {
    const counts = new Map();
    for (const raw of taxa) {
        const taxon = raw.trim();
        if (taxon !== '') {
            counts.set(taxon, (counts.get(taxon) ?? 0) + 1);
        }
    }
    const used = [...counts]
        .map(([taxon, uses]) => ({ taxon, uses }))
        .sort((a, b) => b.uses - a.uses || a.taxon.localeCompare(b.taxon));
    return [...used, ...defaults.filter(t => !counts.has(t)).map(taxon => ({ taxon, uses: 0 }))];
}
