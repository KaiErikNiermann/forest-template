"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.matchBrace = matchBrace;
exports.parseDefs = parseDefs;
exports.unwrap = unwrap;
exports.positionalBody = positionalBody;
exports.notationAddr = notationAddr;
exports.stripComments = stripComments;
const verbatim_js_1 = require("./verbatim.js");
/**
 * Index of the `}` closing the `{` at `open`, or null when it is never closed. A
 * backslash and the character after it are skipped together, so `\{`, `\}` and `\\`
 * are literals. Null rather than -1 so a caller cannot add one to a miss by accident.
 */
function matchBrace(src, open) {
    let depth = 0;
    for (let i = open; i < src.length; i += 1) {
        const ch = src[i];
        if (ch === "\\") {
            i += 1; // an escaped delimiter is a literal — skip the pair
            continue;
        }
        if (ch === "{") {
            depth += 1;
        }
        else if (ch === "}" && (depth -= 1) === 0) {
            return i;
        }
    }
    return null;
}
/** Characters a forester command name may hold. */
const NAME_CHAR = /[A-Za-z0-9\-/?]/;
/**
 * Every `\def\name[a][~b]{body}` in a tree source, in source order. Whitespace may
 * separate the parts. Definitions inside `%` comments and verbatim spans (`!{…}`,
 * `\startverb`, fences: TeX's own `\def`s in a figure) are not forester's and are
 * skipped; a definition whose body never closes is skipped and the scan goes on.
 */
function parseDefs(src) {
    const defs = [];
    const verbatim = (0, verbatim_js_1.findVerbatimSpans)(src);
    let span = 0;
    let i = 0;
    while (i < src.length) {
        while (span < verbatim.length && verbatim[span].endOffset <= i) {
            span += 1;
        }
        const v = verbatim[span];
        if (v !== undefined && i >= v.startOffset) {
            i = v.endOffset;
            continue;
        }
        const ch = src[i];
        if (ch === "\\" && !src.startsWith("\\def\\", i)) {
            i += 2;
            continue;
        }
        if (ch === "%") {
            const eol = src.indexOf("\n", i);
            i = eol === -1 ? src.length : eol;
            continue;
        }
        if (!src.startsWith("\\def\\", i)) {
            i += 1;
            continue;
        }
        let end = i + 5;
        while (end < src.length && NAME_CHAR.test(src[end])) {
            end += 1;
        }
        const name = src.slice(i + 5, end);
        if (name === "") {
            i += 1;
            continue;
        }
        const args = [];
        let cursor = skipSpace(src, end);
        while (src[cursor] === "[") {
            const close = src.indexOf("]", cursor);
            if (close === -1) {
                break;
            }
            const arg = src.slice(cursor + 1, close).trim().replace(/^~\s*/, "");
            if (arg !== "") {
                args.push(arg);
            }
            cursor = skipSpace(src, close + 1);
        }
        const close = src[cursor] === "{" ? matchBody(src, cursor, verbatim) : null;
        if (close === null) {
            i = end;
            continue;
        }
        defs.push({ name, args, body: src.slice(cursor + 1, close), range: { start: i, end: close + 1 } });
        i = close + 1;
    }
    return defs;
}
/**
 * Like matchBrace, but as forester reads a body: braces in a `%` comment or inside a
 * verbatim span (a `\\startverb` block of TeX in a preamble macro) do not count.
 */
function matchBody(src, open, verbatim) {
    let depth = 0;
    let span = 0;
    for (let i = open; i < src.length; i += 1) {
        while (span < verbatim.length && verbatim[span].endOffset <= i) {
            span += 1;
        }
        const v = verbatim[span];
        if (v !== undefined && i >= v.startOffset) {
            i = v.endOffset - 1;
            continue;
        }
        const ch = src[i];
        if (ch === "\\") {
            i += 1;
            continue;
        }
        if (ch === "%") {
            const eol = src.indexOf("\n", i);
            if (eol === -1) {
                return null;
            }
            i = eol;
            continue;
        }
        if (ch === "{") {
            depth += 1;
        }
        else if (ch === "}" && (depth -= 1) === 0) {
            return i;
        }
    }
    return null;
}
const skipSpace = (src, from) => {
    let i = from;
    while (i < src.length && /\s/.test(src[i])) {
        i += 1;
    }
    return i;
};
/**
 * Peel the forester wrapper off a macro body, leaving the TeX it stands for:
 * `#{X}` → `X`, `\notation{addr}{X}` → `X`. Anything else is returned trimmed.
 */
function unwrap(body) {
    const trimmed = body.trim();
    if (trimmed.startsWith("#{") && matchBrace(trimmed, 1) === trimmed.length - 1) {
        return trimmed.slice(2, -1).trim();
    }
    if (trimmed.startsWith(String.raw `\notation{`)) {
        const idEnd = matchBrace(trimmed, String.raw `\notation`.length);
        const bodyOpen = idEnd === null ? -1 : trimmed.indexOf("{", idEnd + 1);
        if (bodyOpen !== -1 && matchBrace(trimmed, bodyOpen) === trimmed.length - 1) {
            return trimmed.slice(bodyOpen + 1, -1).trim();
        }
    }
    return trimmed;
}
/**
 * A body with forester's named parameters (`\arg1`, `\x`) replaced by TeX's
 * positional ones (`#1`, `#2`), in declaration order — the form LaTeX's
 * `\providecommand` and MathLive's macro table both take.
 */
function positionalBody(def, body) {
    return def.args.reduce((acc, arg, i) => acc.replaceAll(`\\${arg}`, `#${i + 1}`), body);
}
/** The notation address a macro is annotated with, if any: `\notation{<addr>}{…}` → `<addr>`. */
function notationAddr(body) {
    const m = /^\\notation\{([^{}]+)\}/.exec(body.trim());
    return m?.[1] ?? null;
}
/**
 * Remove `%`-to-end-of-line comments (an escaped `\%` is a literal percent).
 *
 * Needed before parsing definitions: `trees/base-macros.tree:22` carries a
 * commented-out `% Usage: \def\baire{…}`, which a comment-blind scan happily reports
 * as a real definition — a phantom that can shadow the genuine one.
 */
function stripComments(src) {
    return src
        .split("\n")
        .map((line) => {
        for (let i = 0; i < line.length; i += 1) {
            if (line[i] === "\\") {
                i += 1;
                continue;
            }
            if (line[i] === "%") {
                return line.slice(0, i);
            }
        }
        return line;
    })
        .join("\n");
}
