"use strict";
/**
 * Tree addresses: which are taken, and the next free one. A port of the forester
 * compiler's own allocator (`next_uri` and its helpers in lib/compiler/URI_util.ml of
 * KaiErikNiermann/forester at 23e53a9, the fork the notes forest builds with), so an
 * editor that allocates an address agrees with `forester new`:
 *
 * - an address is `prefix-KEY` or `KEY`, where KEY is exactly 4 base36 digits, read
 *   case-insensitively (stems of another width, like `index`, claim no number);
 * - a tree file's name and an inline `\subtree[addr]` both claim an address;
 * - each prefix has its own numbers, and the next is one past the highest claimed;
 * - an address whose VS Code local-history bucket would equal an existing file's is
 *   skipped (microsoft/vscode#334832: two such files share their saved history).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.STEM_WIDTH = void 0;
exports.keyOfStem = keyOfStem;
exports.splitStem = splitStem;
exports.base36 = base36;
exports.renderAddress = renderAddress;
exports.inlineStems = inlineStems;
exports.historyContrib = historyContrib;
exports.collidesInLocalHistory = collidesInLocalHistory;
exports.nextAddress = nextAddress;
exports.STEM_WIDTH = 4;
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** The number a 4-character base36 stem stands for, case-insensitively; null for any other stem. */
function keyOfStem(stem) {
    if (stem.length !== exports.STEM_WIDTH) {
        return null;
    }
    let key = 0;
    for (const ch of stem.toUpperCase()) {
        const digit = ALPHABET.indexOf(ch);
        if (digit === -1) {
            return null;
        }
        key = key * 36 + digit;
    }
    return key;
}
/** An address split at its last `-` into prefix and key; null when the part after it is not a key. */
function splitStem(stem) {
    const dash = stem.lastIndexOf('-');
    const prefix = dash === -1 ? null : stem.slice(0, dash);
    const key = keyOfStem(dash === -1 ? stem : stem.slice(dash + 1));
    return key === null ? null : { prefix, key };
}
/** `key` in base36, at least 4 digits wide. */
function base36(key) {
    let digits = '';
    let n = key;
    do {
        digits = ALPHABET[n % 36] + digits;
        n = Math.floor(n / 36);
    } while (n > 0);
    return digits.padStart(exports.STEM_WIDTH, '0');
}
/** The address of `key` under `prefix` (none, or empty, for an unprefixed address). */
function renderAddress(prefix, key) {
    return `${prefix === null || prefix === '' ? '' : `${prefix}-`}${base36(key)}`;
}
/**
 * Addresses claimed by inline `\subtree[addr]` in a tree source. A scan, not a parse,
 * as in the compiler: it must work on a source that does not parse, and a stem read
 * out of a comment only spends an address. The id ends at `]` on the same line.
 */
function inlineStems(source) {
    const stems = [];
    const command = '\\subtree';
    let i = source.indexOf(command);
    while (i !== -1) {
        let j = i + command.length;
        while (source[j] === ' ' || source[j] === '\t') {
            j++;
        }
        if (source[j] === '[') {
            const start = j + 1;
            let stop = start;
            while (stop < source.length && source[stop] !== ']' && source[stop] !== '\n') {
                stop++;
            }
            if (source[stop] === ']') {
                stems.push(source.slice(start, stop).trim());
                j = stop;
            }
        }
        i = source.indexOf(command, j);
    }
    return stems;
}
/** One stem's share of VS Code's 32-bit local-history path hash ($h \gets 31h + c$ over its characters). */
function historyContrib(stem) {
    let h = 0;
    for (let i = 0; i < stem.length; i++) {
        h = (Math.imul(h, 31) + stem.charCodeAt(i)) | 0;
    }
    return h;
}
/**
 * Whether `stem` would share a local-history bucket with one of `fileStems`: for equal
 * lengths in one directory the shared path prefix and suffix cancel, so the stems'
 * own contributions decide it.
 */
function collidesInLocalHistory(fileStems, stem) {
    const contrib = historyContrib(stem);
    return fileStems.some(existing => existing.length === stem.length && existing !== stem && historyContrib(existing) === contrib);
}
/**
 * The next free address under `prefix`: one past the highest key that prefix claims
 * (so 0001 in an empty forest), or a random unclaimed key; in both cases stepping over
 * keys whose address collides in VS Code's local history.
 */
function nextAddress(claims, opts = {}) {
    const prefix = opts.prefix === undefined || opts.prefix === '' ? null : opts.prefix;
    const keys = [...claims.fileStems, ...claims.inlineStems]
        .map(splitStem)
        .filter((s) => s !== null && s.prefix === prefix)
        .map(s => s.key);
    const collides = (key) => collidesInLocalHistory(claims.fileStems, renderAddress(prefix, key));
    if (opts.mode === 'random') {
        const taken = new Set(keys);
        const random = opts.random ?? Math.random;
        for (;;) {
            const key = Math.floor(random() * (36 ** exports.STEM_WIDTH - 1));
            if (!taken.has(key) && !collides(key)) {
                return renderAddress(prefix, key);
            }
        }
    }
    let key = keys.reduce((max, k) => Math.max(max, k), 0) + 1;
    while (collides(key)) {
        key++;
    }
    return renderAddress(prefix, key);
}
