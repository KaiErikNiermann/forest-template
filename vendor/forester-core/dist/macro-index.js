"use strict";
/**
 * Detect handrolled LaTeX where a forester macro already exists. Used by the notes
 * forest's build (macro-check) and the extension's validator; until 2026-11-28 each
 * kept its own copy, held in step by a golden test.
 *
 * Why this exists: `trees/base-macros.tree` defines `\def\N{\notation{<addr>}{\mathbb{N}}}`,
 * but nothing stops an author typing `#{\mathbb{N}}`. The glyph is identical, so the
 * mistake is invisible — except that the `\notation` hover popover silently does not
 * appear. Inverting the macro table turns "did you mean the macro?" into a lookup.
 *
 * Scope, deliberately narrow (see the plan):
 *   - ZERO-ARITY macros only. An argument macro's expansion has holes
 *     (`\polyring[ring][var]` → `\ring[\var]`), which needs unification, not substring
 *     matching.
 *   - `#{…}` / `##{…}` math spans only. Inside a raw `!{…}` group forester expands
 *     NOTHING, so only macros carrying a `\providecommand` LaTeX shim work there and
 *     the handrolled spelling is the correct one. (The extension gets this for free:
 *     ForesterDocumentValidator already drops diagnostics inside raw groups and
 *     \startverb…\stopverb.)
 *
 * A hit is a CANDIDATE, not a verdict. Semantic macros have generic expansions —
 * `\like` is `\mathcal{L}`, but `\mathcal{L}` is just as likely to be a first-order
 * language or a space of linear maps. Hence the pragma below, and hence the check
 * ships advisory rather than as a build gate.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildInverseIndex = buildInverseIndex;
exports.allowedByPragma = allowedByPragma;
exports.findHandrolls = findHandrolls;
const macros_js_1 = require("./macros.js");
const verbatim_js_1 = require("./verbatim.js");
/** An expansion worth flagging must be a real command, not `'` or `\,`. */
const MIN_EXPANSION_LENGTH = 6;
/** `% macro-check: allow \mathbb{R}` — file-scoped, one expansion (or macro name) each. */
const PRAGMA_RE = /^\s*%\s*macro-check:\s*allow\s+(\S+)\s*$/;
/**
 * Whitespace mostly carries no meaning here, so strip it — but a CONTROL SYMBOL whose
 * payload IS whitespace (`\ `, the control space) must survive, or it merges with the
 * command after it. `\def\neq{#{\ \mathrlap{\,/}{=}\ }}` would otherwise key on
 * `\\mathrlap…`: a line break followed by a garbage csname. Control symbols are parked
 * parked as a numeric escape across the strip and restored afterwards.
 */
function norm(s) {
    let out = "";
    for (let i = 0; i < s.length; i += 1) {
        const ch = s[i] ?? "";
        if (ch === "\\" && i + 1 < s.length && !/[A-Za-z]/.test(s[i + 1] ?? "")) {
            out += ch + s[i + 1]; // control symbol — its payload may BE the whitespace
            i += 1;
            continue;
        }
        if (/\s/.test(ch)) {
            continue;
        }
        out += ch;
    }
    return out;
}
/**
 * Invert `base-macros.tree`: expansion → the macro that stands for it. Zero-arity
 * definitions with a distinctive body only; the first definition wins, so an earlier
 * macro is never shadowed by a later synonym.
 */
function buildInverseIndex(baseMacrosSrc) {
    const index = new Map();
    // Comments first: a commented-out `\def` is documentation, not a definition.
    for (const def of (0, macros_js_1.parseDefs)((0, macros_js_1.stripComments)(baseMacrosSrc))) {
        if (def.args.length > 0) {
            continue;
        }
        const expansion = (0, macros_js_1.unwrap)(def.body);
        if (!expansion.includes("\\")) {
            continue;
        }
        const key = norm(expansion);
        if (key.length < MIN_EXPANSION_LENGTH) {
            continue;
        }
        const seen = index.get(key);
        if (seen) {
            if (seen.macro !== def.name) {
                seen.alternatives.push(def.name);
            }
            continue;
        }
        index.set(key, {
            macro: def.name,
            expansion,
            notation: (0, macros_js_1.notationAddr)(def.body),
            alternatives: [],
        });
    }
    return index;
}
/**
 * Raw groups (`!{…}`), `\startverb` blocks and fences, where forester expands nothing
 * and the handrolled spelling is correct: the verbatim spans of verbatim.ts.
 */
function excludedSpans(src) {
    return (0, verbatim_js_1.findVerbatimSpans)(src).map((s) => ({ start: s.startOffset, end: s.endOffset }));
}
/** True when `%` opens a comment before `offset` on the same line (escaped `\%` does not). */
function onCommentLine(src, offset) {
    const lineStart = src.lastIndexOf("\n", offset - 1) + 1;
    for (let i = lineStart; i < offset; i += 1) {
        if (src[i] === "\\") {
            i += 1;
            continue;
        }
        if (src[i] === "%") {
            return true;
        }
    }
    return false;
}
/** Expansions (or macro names) this file has explicitly excused. */
function allowedByPragma(src) {
    const allowed = new Set();
    for (const line of src.split("\n")) {
        const m = PRAGMA_RE.exec(line);
        if (m?.[1]) {
            allowed.add(norm(m[1]));
        }
    }
    return allowed;
}
/**
 * Every math span in `treeSrc` that spells out an indexed expansion. One hit per
 * (span, macro) pair — a span with three stray `\mathbb{N}`s is one thing to edit.
 */
function findHandrolls(treeSrc, index) {
    const allowed = allowedByPragma(treeSrc);
    const excluded = excludedSpans(treeSrc);
    const hits = [];
    const spanRe = /##?\{/g;
    for (let m = spanRe.exec(treeSrc); m !== null; m = spanRe.exec(treeSrc)) {
        if (excluded.some((sp) => m.index >= sp.start && m.index < sp.end)) {
            continue;
        }
        if (onCommentLine(treeSrc, m.index)) {
            continue;
        }
        const open = m.index + m[0].length - 1;
        const close = (0, macros_js_1.matchBrace)(treeSrc, open);
        if (close === null) {
            continue;
        }
        const body = treeSrc.slice(open + 1, close);
        for (const [key, entry] of index) {
            if (allowed.has(key) || allowed.has(norm(`\\${entry.macro}`))) {
                continue;
            }
            // Locate each occurrence in the ORIGINAL text: normalisation drops the
            // whitespace the offsets are measured in, so scan the raw body directly.
            let at = body.indexOf(entry.expansion);
            while (at !== -1) {
                hits.push({
                    startOffset: open + 1 + at,
                    endOffset: open + 1 + at + entry.expansion.length,
                    macro: entry.macro,
                    alternatives: entry.alternatives,
                    expansion: entry.expansion,
                    notation: entry.notation,
                });
                at = body.indexOf(entry.expansion, at + entry.expansion.length);
            }
        }
        spanRe.lastIndex = close;
    }
    return hits.sort((a, b) => a.startOffset - b.startOffset);
}
