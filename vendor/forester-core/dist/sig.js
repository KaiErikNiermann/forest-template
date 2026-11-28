"use strict";
/**
 * The `%! sig` macro-signature grammar: a comment line above a `\def` that declares
 * what each argument of a custom construct accepts.
 *
 *   %! sig \embed(opts: flags{mode: image|code|raw, width?: number, align?: left|center|right}, target: @artifact-ref, caption?: content)
 *
 * `kind` is one of: `a|b|c` (an enum, pipe-separated), `number`, `content` (forester
 * content, no scalar constraint), `opaque` (no checks), `@source` (a value set each
 * host resolves itself: @language @figure @taxon @meta-key @tree-id @artifact-ref
 * @bib-ref), or `flags{ k: kind, k2?: kind }` (a whitespace-separated flag string
 * whose first field is the bareword positional and the rest `key=value`).
 *
 * The notes forest's build validates construct options against these signatures,
 * and the editors use them for completion, hover and diagnostics; this module is
 * the one parser all of them import.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseSigLine = parseSigLine;
exports.parseMacroSigs = parseMacroSigs;
exports.flagsOf = flagsOf;
exports.validateFlags = validateFlags;
// ── parsing ────────────────────────────────────────────────────────────────
// Split on top-level commas, respecting `{…}` nesting (so flags bodies stay intact).
function splitTopLevel(s) {
    const out = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c === '{') {
            depth++;
        }
        else if (c === '}') {
            depth--;
        }
        else if (c === ',' && depth === 0) {
            out.push(s.slice(start, i));
            start = i + 1;
        }
    }
    const tail = s.slice(start).trim();
    if (tail) {
        out.push(tail);
    }
    return out.map(x => x.trim()).filter(Boolean);
}
function parseKind(raw) {
    const s = raw.trim();
    if (s.startsWith('flags{') && s.endsWith('}')) {
        return { tag: 'flags', fields: splitTopLevel(s.slice('flags{'.length, -1)).map(parseField) };
    }
    if (s.startsWith('@')) {
        return { tag: 'dynamic', source: s.slice(1) };
    }
    if (s === 'number') {
        return { tag: 'number' };
    }
    if (s === 'content') {
        return { tag: 'content' };
    }
    if (s === 'opaque') {
        return { tag: 'opaque' };
    }
    return { tag: 'enum', values: s.split('|').map(v => v.trim()).filter(Boolean) };
}
const FIELD_RE = /^(\w+)(\?)?\s*:\s*(.+)$/s;
function parseField(raw) {
    const m = FIELD_RE.exec(raw.trim());
    if (!m) {
        throw new Error(`bad sig field: ${JSON.stringify(raw)}`);
    }
    return { name: m[1], optional: m[2] === '?', kind: parseKind(m[3]) };
}
const SIG_RE = /^\s*%!\s*sig\s+\\(\S+?)\s*\((.*)\)\s*$/;
/** Parse a single `%! sig …` line, or null if the line isn't a signature. */
function parseSigLine(line) {
    const m = SIG_RE.exec(line);
    if (!m) {
        return null;
    }
    const params = splitTopLevel(m[2]).map((spec) => {
        const f = parseField(spec);
        return { name: f.name, optional: f.optional, kind: f.kind };
    });
    return { command: `\\${m[1]}`, params };
}
/** Collect every `%! sig` in a `.tree` source, keyed by command (with backslash). */
function parseMacroSigs(source) {
    const out = new Map();
    for (const line of source.split('\n')) {
        if (!line.includes('%! sig')) {
            continue;
        }
        const sig = parseSigLine(line);
        if (sig) {
            out.set(sig.command, sig);
        }
    }
    return out;
}
/** The flag fields of a `flags{…}` param of `sig` named `param`, else undefined. */
function flagsOf(sig, param) {
    const p = sig.params.find(x => x.name === param);
    return p && p.kind.tag === 'flags' ? p.kind.fields : undefined;
}
// ── validation (flags) ──────────────────────────────────────────────────────
/** Validate a whitespace-separated flag string against a `flags{…}` schema. */
function validateFlags(fields, raw, construct = '') {
    const value = {};
    const diagnostics = [];
    const positional = fields[0];
    for (const tok of raw.trim().split(/\s+/).filter(Boolean)) {
        const eq = tok.indexOf('=');
        if (eq === -1) {
            if (positional && positional.kind.tag === 'enum') {
                if (positional.kind.values.includes(tok)) {
                    value[positional.name] = tok;
                }
                else {
                    diagnostics.push({ construct, param: positional.name, message: `unknown ${positional.name} '${tok}' (expected ${positional.kind.values.join('|')})` });
                }
            }
            else {
                diagnostics.push({ construct, param: '', message: `unexpected token '${tok}'` });
            }
            continue;
        }
        const key = tok.slice(0, eq);
        const v = tok.slice(eq + 1);
        const field = fields.find(f => f.name === key);
        if (!field) {
            diagnostics.push({ construct, param: key, message: `unknown flag '${key}'` });
            continue;
        }
        if (field.kind.tag === 'enum' && !field.kind.values.includes(v)) {
            diagnostics.push({ construct, param: key, message: `'${key}' expects ${field.kind.values.join('|')}, got '${v}'` });
            continue;
        }
        value[key] = v;
    }
    return { value, diagnostics };
}
