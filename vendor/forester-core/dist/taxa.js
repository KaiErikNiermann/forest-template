"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TAXON_ABBREVIATIONS = void 0;
exports.taxaIn = taxaIn;
exports.rankTaxa = rankTaxa;
exports.parseTaxonAndTitle = parseTaxonAndTitle;
exports.taxonAbbreviation = taxonAbbreviation;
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
// ── Typed taxa ───────────────────────────────────────────────────────────────
/** Taxon (lower case) → its primary abbreviation, accepted when typing `thm: Title`. */
exports.TAXON_ABBREVIATIONS = {
    'theorem': 'thm', 'definition': 'def', 'proposition': 'prop', 'lemma': 'lem', 'corollary': 'cor',
    'example': 'ex', 'remark': 'rem', 'proof': 'pf', 'section': 'sec', 'chapter': 'ch', 'note': 'note',
    'conjecture': 'conj', 'axiom': 'ax', 'construction': 'const', 'observation': 'obs', 'exercise': 'exer',
    'problem': 'prob', 'solution': 'soln', 'algorithm': 'alg', 'discussion': 'disc', 'warning': 'warn',
    'nota-bene': 'nb', 'appendix': 'app', 'explication': 'expl', 'figure': 'fig',
};
/** Further abbreviations accepted on input, mapping to a full taxon. */
const ALTERNATIVE_ABBREVIATIONS = { 'defn': 'definition', 'eg': 'example', 'rmk': 'remark' };
const ABBREVIATION_TO_TAXON = new Map([
    ...Object.entries(ALTERNATIVE_ABBREVIATIONS),
    ...Object.entries(exports.TAXON_ABBREVIATIONS).map(([taxon, abbrev]) => [abbrev, taxon]),
]);
/**
 * A typed `taxon: Title` split into taxon and title: a known abbreviation becomes
 * its taxon, a known taxon or any short lower-case word is kept, and anything else
 * (no colon, a colon far in) is all title. Taxa come back in lower case.
 */
function parseTaxonAndTitle(input) {
    const colon = input.indexOf(':');
    if (colon > 0 && colon < 30) {
        const word = input.slice(0, colon).trim().toLowerCase();
        const title = input.slice(colon + 1).trim();
        const known = ABBREVIATION_TO_TAXON.get(word);
        if (known !== undefined) {
            return { taxon: known, title };
        }
        if (word in exports.TAXON_ABBREVIATIONS || (/^[a-z-]+$/.test(word) && word.length <= 20)) {
            return { taxon: word, title };
        }
    }
    return { title: input };
}
/** The short label for a taxon: `custom` if given, else the built-in abbreviation, else its first three letters. */
function taxonAbbreviation(taxon, custom) {
    if (custom) {
        return custom;
    }
    const lower = taxon.toLowerCase();
    return exports.TAXON_ABBREVIATIONS[lower] ?? lower.slice(0, 3);
}
