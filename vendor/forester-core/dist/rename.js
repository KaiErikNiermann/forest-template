"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.renamePlan = renamePlan;
exports.applyEdits = applyEdits;
/**
 * Renaming a tree's address as a plan: which file moves (or which inline
 * `\subtree[id]` is rewritten) and which references change, for a host to apply
 * (VS Code as a WorkspaceEdit, the notes dev server through its file writes). Pure:
 * the host passes every tree source in.
 *
 * References are rewritten in every link form (links.ts, plus the workspace's
 * `.forester-links.json` aliases), outside comments, `\startverb`, `!{…}` raw groups
 * and fences (tree-scan.ts masks them), so a commented-out or verbatim mention is
 * left as written.
 */
const addresses_js_1 = require("./addresses.js");
const completion_js_1 = require("./completion.js");
const links_js_1 = require("./links.js");
const tree_scan_js_1 = require("./tree-scan.js");
/** Characters an address may hold: forester's own (letters, digits, `-`, `_`, `.`), no path separators. */
const ADDRESS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The same path with its file named `stem.tree`, keeping its directory and separator. */
function withStem(path, stem) {
    const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return `${path.slice(0, slash + 1)}${stem}.tree`;
}
/** Every address the sources claim, case-folded: file stems and inline subtree ids. */
function claimed(sources) {
    const out = new Set();
    for (const s of sources) {
        out.add((0, tree_scan_js_1.fileIdOf)(s.path).toUpperCase());
        for (const stem of (0, addresses_js_1.inlineStems)(s.text)) {
            out.add(stem.toUpperCase());
        }
    }
    return out;
}
/** Where `\subtree[from]`'s id sits in `text` (outside masked text), or null. */
function inlineDeclaration(text, from) {
    const { decls } = (0, tree_scan_js_1.scanSource)(text, '');
    for (const d of decls) {
        if (d.id !== from) {
            continue;
        }
        const open = text.indexOf('[', d.offset);
        const start = text.indexOf(from, open);
        if (start !== -1) {
            return { start, end: start + from.length };
        }
    }
    return null;
}
/** Offsets of the targets of `extra` link patterns naming `from`, outside masked text. */
function aliasTargets(text, from, extra) {
    if (extra.length === 0) {
        return [];
    }
    const { masked } = (0, tree_scan_js_1.scanSource)(text, '');
    const offsets = [];
    for (const re of (0, completion_js_1.linkDefinitionRegexes)(extra)) {
        const withIndices = new RegExp(re.source, 'dg');
        for (const m of masked.matchAll(withIndices)) {
            if (m[1] === from) {
                offsets.push(m.indices[1][0]);
            }
        }
    }
    return offsets;
}
/**
 * The plan for renaming the tree at address `from` to `to` across `sources` (every
 * tree file of the forest). Refused when `to` is not a valid address or is already
 * claimed (case-insensitively, as the allocator compares), or when nothing claims
 * `from`. `linkPatterns` are the workspace's link forms; the built-in forms are always
 * rewritten, the custom ones on top.
 */
function renamePlan(sources, from, to, linkPatterns = completion_js_1.BUILTIN_LINK_PATTERNS) {
    if (!ADDRESS.test(to)) {
        return { ok: false, reason: `"${to}" is not an address: letters, digits, ".", "_" and "-" only` };
    }
    if (to === from) {
        return { ok: false, reason: 'the new address is the old one' };
    }
    const taken = claimed(sources);
    if (taken.has(to.toUpperCase())) {
        return { ok: false, reason: `${to} is already claimed by a tree (addresses compare case-insensitively)` };
    }
    if (!taken.has(from.toUpperCase())) {
        return { ok: false, reason: `no tree has the address ${from}` };
    }
    const file = sources.find(s => (0, tree_scan_js_1.fileIdOf)(s.path) === from);
    if (file === undefined && !sources.some(s => inlineDeclaration(s.text, from) !== null)) {
        return { ok: false, reason: `no tree is named exactly ${from} (addresses in links are case-sensitive)` };
    }
    const edits = [];
    const builtinForms = new Set(completion_js_1.BUILTIN_LINK_PATTERNS.map(p => p.pattern));
    const extra = linkPatterns.filter(p => !builtinForms.has(p.pattern));
    for (const s of sources) {
        const offsets = new Set();
        // Self-links too: a link from the tree to itself names the address as well.
        for (const o of (0, links_js_1.linkOccurrences)(s.text, (0, tree_scan_js_1.fileIdOf)(s.path), () => true, { selfLinks: true })) {
            if (o.target === from) {
                offsets.add(o.targetOffset);
            }
        }
        for (const at of aliasTargets(s.text, from, extra)) {
            offsets.add(at);
        }
        for (const at of offsets) {
            edits.push({ path: s.path, start: at, end: at + from.length, text: to });
        }
        if (file === undefined) {
            const decl = inlineDeclaration(s.text, from);
            if (decl !== null) {
                edits.push({ path: s.path, start: decl.start, end: decl.end, text: to });
            }
        }
    }
    edits.sort((a, b) => a.path.localeCompare(b.path) || a.start - b.start);
    return { ok: true, plan: { move: file === undefined ? null : { from: file.path, to: withStem(file.path, to) }, edits } };
}
/** `text` with `edits` (all for one file) applied, last first so offsets hold. */
function applyEdits(text, edits) {
    return [...edits].sort((a, b) => b.start - a.start).reduce((acc, e) => acc.slice(0, e.start) + e.text + acc.slice(e.end), text);
}
