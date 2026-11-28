"use strict";
/**
 * The one brace-aware scan of a `.tree` source.
 *
 * A `.tree` file holds many trees: every inline `\subtree[id]{…}` is a tree of
 * its own, nested to any depth, sharing the file with its siblings and parents.
 * Two consumers need to know where those boundaries fall:
 *
 *   - links.ts — to attribute a link to the innermost subtree containing it
 *     rather than to every tree in the file (the graph, in every host);
 *   - the notes forest's source links — to map a subtree address to the line
 *     its `\subtree[id]` is declared on.
 *
 * Verbatim spans (`!{ … }` raw groups, `\startverb … \stopverb`, ``` fences) are
 * found by @forester/core's verbatimSpanEnd, the scanner the editor uses, and
 * blanked whole: nothing in them is forester, and a `%` inside a raw group is TeX's
 * or a literal, never a comment that could swallow the group's closing brace.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.fileIdOf = exports.lineOf = exports.lineStarts = exports.ownerAt = exports.scanSource = void 0;
const verbatim_js_1 = require("./verbatim.js");
const SUBTREE_OPEN = /\\subtree\s*\[\s*([^\]\s]+)\s*\]\s*\{/y;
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
const scanSource = (source, fileId) => {
    const spans = [];
    const decls = [];
    const blanks = [];
    const stack = [];
    let depth = 0;
    let spanStart = 0;
    const closeSpan = (at) => {
        if (at > spanStart) {
            spans.push({ start: spanStart, end: at, owner: stack.at(-1)?.id ?? fileId });
        }
        spanStart = at;
    };
    /** `%` … EOL: blank it, skip past it. */
    const skipComment = (from) => {
        const hit = source.indexOf("\n", from + 1);
        const end = hit === -1 ? source.length : hit;
        blanks.push([from, end]);
        return end;
    };
    /** A verbatim span opening at `from`: blank it whole and skip past it, or null for none. */
    const skipVerbatim = (from) => {
        const end = (0, verbatim_js_1.verbatimSpanEnd)(source, from);
        if (end === null) {
            return null;
        }
        blanks.push([from, end]);
        return end;
    };
    /** Everything starting with `\`: an escape, a verbatim block, a subtree, or a plain command. */
    const atBackslash = (from) => {
        const next = source[from + 1];
        // `\{`, `\}`, `\%`, `\\` — escaped, so neither structure nor comment start.
        if (next === "{" || next === "}" || next === "%" || next === "\\") {
            return from + 2;
        }
        const verbatim = skipVerbatim(from);
        if (verbatim !== null) {
            return verbatim;
        }
        SUBTREE_OPEN.lastIndex = from;
        const open = SUBTREE_OPEN.exec(source);
        if (!open) {
            return from + 2;
        } // any other command: consume its first char too
        closeSpan(SUBTREE_OPEN.lastIndex); // the header itself belongs to the parent
        // `from` is the backslash — the position a reader wants to be taken to,
        // not the body offset the span starts at.
        decls.push({ id: open[1], offset: from });
        stack.push({ id: open[1], depth });
        depth += 1;
        return SUBTREE_OPEN.lastIndex;
    };
    const atCloseBrace = (from) => {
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
            case "\\": {
                i = atBackslash(i);
                break;
            }
            case "%": {
                i = skipComment(i);
                break;
            }
            case "!":
            case "`": {
                i = skipVerbatim(i) ?? i + 1;
                break;
            }
            case "{": {
                depth += 1;
                i += 1;
                break;
            }
            case "}": {
                i = atCloseBrace(i);
                break;
            }
            default: {
                i += 1;
            }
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
    return { masked: masked + source.slice(cursor), spans, decls };
};
exports.scanSource = scanSource;
/** Owner of `offset`; binary search over the ascending spans. */
const ownerAt = (spans, offset, fallback) => {
    let lo = 0;
    let hi = spans.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const s = spans[mid];
        if (offset < s.start) {
            hi = mid - 1;
        }
        else if (offset >= s.end) {
            lo = mid + 1;
        }
        else {
            return s.owner;
        }
    }
    return fallback;
};
exports.ownerAt = ownerAt;
/** Offsets at which each line of `source` begins, ascending. `[0]` is line 1. */
const lineStarts = (source) => {
    const starts = [0];
    for (let i = source.indexOf("\n"); i !== -1; i = source.indexOf("\n", i + 1)) {
        starts.push(i + 1);
    }
    return starts;
};
exports.lineStarts = lineStarts;
/** 1-based line containing `offset`; binary search over {@link lineStarts}. */
const lineOf = (starts, offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset) {
            lo = mid;
        }
        else {
            hi = mid - 1;
        }
    }
    return lo + 1;
};
exports.lineOf = lineOf;
/** A file tree's address is its basename — `trees/00FK.tree` → `00FK`. */
const fileIdOf = (sourcePath) => sourcePath.replace(/^.*[/\\]/, "").replace(/\.tree$/, "");
exports.fileIdOf = fileIdOf;
