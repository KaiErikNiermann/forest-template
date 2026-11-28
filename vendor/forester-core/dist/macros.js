"use strict";
/**
 * The one parser for forester macro definitions (a forest's base-macros tree).
 *
 * Forester macro definitions look like
 *
 *   \def\Hom{#{\operatorname{\textrm{Hom}}}}
 *   \def\LT{\notation{<addr>}{\operatorname{\textrm{LT}}}}
 *   \def\Lim[arg1]{\operatorname{\textrm{lim}}_{\arg1}}
 *
 * and several tools read them: the notes forest's LaTeX shims, editor macro table
 * and build-time macro check, and the extension's handroll diagnostic (macro-index.ts).
 *
 * Brace scanning is escape-aware (`\{` and `\}` are literals, not delimiters), which
 * matters for bodies like `\def\brc[x]{#{{\mathopen{}\left\{\x\right\}\mathclose{}}}}`.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.matchBrace = matchBrace;
exports.parseDefs = parseDefs;
exports.unwrap = unwrap;
exports.positionalBody = positionalBody;
exports.notationAddr = notationAddr;
exports.stripComments = stripComments;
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
/** Every `\def\name[a][b]{body}` in a tree source, in source order. */
function parseDefs(src) {
    const defs = [];
    const head = /\\def\\([A-Za-z][A-Za-z0-9-]*)((?:\[[A-Za-z0-9]+\])*)\{/g;
    for (let m = head.exec(src); m !== null; m = head.exec(src)) {
        const open = m.index + m[0].length - 1;
        const close = matchBrace(src, open);
        if (close === null) {
            continue;
        } // malformed definition — skip it rather than abandoning the file
        defs.push({
            name: m[1] ?? "",
            args: [...(m[2] ?? "").matchAll(/\[([A-Za-z0-9]+)\]/g)].map((a) => a[1] ?? ""),
            body: src.slice(open + 1, close),
        });
        head.lastIndex = close;
    }
    return defs;
}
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
