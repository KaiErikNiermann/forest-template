"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ARGUMENT_TRIGGER_CHARACTERS = exports.LANGUAGES = exports.BUILTIN_LINK_PATTERNS = void 0;
exports.linkRegexes = linkRegexes;
exports.linkDefinitionRegexes = linkDefinitionRegexes;
exports.linkTriggerCharacters = linkTriggerCharacters;
exports.linkContext = linkContext;
exports.treeEntries = treeEntries;
exports.artifactRefs = artifactRefs;
exports.resolveFromForest = resolveFromForest;
exports.argContext = argContext;
exports.paramsFor = paramsFor;
exports.argumentEntries = argumentEntries;
exports.formatKind = formatKind;
exports.formatSignature = formatSignature;
exports.forestFromQuery = forestFromQuery;
exports.activeLinkPatterns = activeLinkPatterns;
/**
 * Completion for Forester sources, independent of any editor: which command
 * argument or link the cursor is in, and the entries to offer there. Each host
 * (the VS Code client, the language server, the notes forest's page editor) maps a
 * `CompletionEntry` onto its own item type and replaces the last `replace`
 * characters before the cursor with `insertText`.
 */
const command_metadata_js_1 = require("./command-metadata.js");
const meta_keys_js_1 = require("./meta-keys.js");
const taxa_js_1 = require("./taxa.js");
exports.BUILTIN_LINK_PATTERNS = [
    { pattern: '\\transclude{', closingChar: '}', triggerChar: '{', description: 'Transclude a tree' },
    { pattern: '\\import{', closingChar: '}', triggerChar: '{', description: 'Import a tree' },
    { pattern: '\\export{', closingChar: '}', triggerChar: '{', description: 'Export a tree' },
    { pattern: '\\ref{', closingChar: '}', triggerChar: '{', description: 'Reference a tree' },
    { pattern: '](', closingChar: ')', triggerChar: '(', description: 'Markdown-style link [text](id)' },
    { pattern: '[[', closingChar: ']]', triggerChar: '[', description: 'Wiki-style link [[id]]' },
];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** What may follow a pattern's opening text before its closing character. */
function bodyClass(closingChar) {
    switch (closingChar) {
        case '}': return '[^}]*';
        case ')': return '[^)]*';
        case ']]': return '[^\\]]*';
        default: return `[^${escapeRegex(closingChar)}]*`;
    }
}
/** One regex per pattern matching an unclosed link that ends at the cursor. */
function linkRegexes(patterns) {
    return patterns.map(p => new RegExp(`${escapeRegex(p.pattern)}(${bodyClass(p.closingChar)})$`));
}
/** One regex per pattern matching a complete link, for go-to-definition (global). */
function linkDefinitionRegexes(patterns) {
    return patterns.map(p => new RegExp(`${escapeRegex(p.pattern)}(${bodyClass(p.closingChar)})${escapeRegex(p.closingChar)}`, 'g'));
}
function linkTriggerCharacters(patterns) {
    return [...new Set(patterns.map(p => p.triggerChar))];
}
/**
 * When `linePrefix` (the line up to the cursor) ends inside a link, the address
 * typed so far; else null. The earliest-starting match wins, as one alternation would.
 */
function linkContext(linePrefix, patterns = exports.BUILTIN_LINK_PATTERNS) {
    let best = null;
    for (const re of linkRegexes(patterns)) {
        const m = re.exec(linePrefix);
        if (m && (best === null || m.index < best.index)) {
            best = { index: m.index, typed: m[1] };
        }
    }
    return best && { typed: best.typed };
}
/** An entry per tree, inserting its address over the `replace` characters typed. */
function treeEntries(trees, replace, opts = {}) {
    return trees.map(({ uri: id, title, taxon }) => ({
        label: title === null ? `[${id}]` : opts.showId ? `[${id}] ${title}` : title,
        insertText: id,
        replace,
        kind: 'tree',
        description: taxon ?? '',
        filterText: `${id} ${title ?? ''} ${taxon ?? ''}`,
        detail: `${taxon ?? 'Tree'} [${id}]`,
        ...(title === null ? {} : { documentation: title }),
    }));
}
// ── Command arguments ────────────────────────────────────────────────────────
/** A code-language set for `@language` (highlight.js common aliases). */
exports.LANGUAGES = [
    'lean', 'typescript', 'ts', 'javascript', 'js', 'python', 'py', 'bash', 'sh',
    'json', 'yaml', 'toml', 'xml', 'html', 'css', 'scss', 'rust', 'go', 'c', 'cpp',
    'java', 'haskell', 'ocaml', 'sql', 'markdown', 'latex', 'plaintext',
];
/**
 * Artifact keys an `\embed` target can reference, declared in the same tree as
 * `\meta{artifact-file:KEY}{…}` (artifacts don't cross trees), in the `#artifact:KEY`
 * form an embed target takes.
 */
function artifactRefs(text) {
    const keys = new Set();
    for (const m of text.matchAll(/\\meta\s*\{\s*artifact-file:([^{}]+?)\s*\}/g)) {
        keys.add(`#artifact:${m[1].trim()}`);
    }
    return [...keys];
}
/**
 * The dynamic sources answerable from the forest and the open document alone;
 * undefined for the rest (`@figure`, which needs the file system).
 */
function resolveFromForest(source, trees, text) {
    switch (source) {
        case 'language': return exports.LANGUAGES;
        // The forest's own taxa by use, then the unused defaults.
        case 'taxon': return (0, taxa_js_1.rankTaxa)(trees.map(t => t.taxon).filter((t) => !!t)).map(t => t.taxon);
        // Nothing declares meta keys, so the forest's own usage is the vocabulary, plus
        // the document's, so a key just typed is offered before the next rebuild.
        case 'meta-key': return (0, meta_keys_js_1.collectMetaKeys)(trees.map(t => t.metas ?? {}), text)
            .map(s => (s.namespaced ? { value: s.key, detail: 'prefix' } : s.key));
        case 'tree-id': return trees.map(t => t.uri).filter(Boolean);
        case 'artifact-ref': return artifactRefs(text);
        // Citations target reference trees, which carry the `Reference` taxon.
        case 'bib-ref': return trees.filter(t => t.taxon?.toLowerCase() === 'reference').map(t => t.uri).filter(Boolean);
        default: return undefined;
    }
}
/**
 * The `\command` and 0-based brace-argument index the cursor is in, plus the text
 * typed so far in that argument, from the line up to the cursor. The cursor must be
 * inside an unmatched `{`; balanced `{…}`/`[…]`/`(…)` groups before it are earlier
 * arguments, and only brace groups advance the index, matching how `%! sig` params
 * map onto a macro's brace binders (`\embed{opts}{target}`: target is index 1).
 */
function argContext(line) {
    let depth = 0;
    let open = -1;
    for (let i = line.length - 1; i >= 0; i--) {
        const ch = line[i];
        if (ch === '}') {
            depth++;
        }
        else if (ch === '{') {
            if (depth === 0) {
                open = i;
                break;
            }
            depth--;
        }
    }
    if (open === -1) {
        return null;
    }
    const typed = line.slice(open + 1);
    let i = open - 1;
    let argIndex = 0;
    for (;;) {
        while (i >= 0 && /\s/.test(line[i])) {
            i--;
        }
        if (i < 0) {
            return null;
        }
        const ch = line[i];
        if (ch === '}' || ch === ']' || ch === ')') {
            const openCh = ch === '}' ? '{' : ch === ']' ? '[' : '(';
            let d = 0;
            while (i >= 0) {
                if (line[i] === ch) {
                    d++;
                }
                else if (line[i] === openCh) {
                    d--;
                    if (d === 0) {
                        i--;
                        break;
                    }
                }
                i--;
            }
            if (ch === '}') {
                argIndex++;
            }
            continue;
        }
        break;
    }
    const cm = /\\(\w+)$/.exec(line.slice(0, i + 1));
    return cm ? { command: `\\${cm[1]}`, argIndex, typed } : null;
}
/** A command's parameters: a project `%! sig` first, then the builtin metadata. */
function paramsFor(command, projectSigs) {
    return projectSigs.get(command)?.params ?? command_metadata_js_1.BUILTIN_PARAMS.get(command);
}
const lastWord = (typed) => /(\S*)$/.exec(typed)?.[1] ?? '';
function valueEntries(values, replace, kindLabel) {
    return values.map((v, i) => {
        const { value, detail } = typeof v === 'string' ? { value: v, detail: kindLabel } : v;
        return { label: value, insertText: value, replace, kind: 'value', detail, sortText: String(i).padStart(4, '0') };
    });
}
async function valuesFor(kind, resolve) {
    if (kind.tag === 'enum') {
        return kind.values;
    }
    if (kind.tag === 'dynamic') {
        return resolve(kind.source);
    }
    return [];
}
/** Inside a `flags{…}` argument: the mode bareword, the other flags' `key=`, or a flag's values. */
async function flagEntries(fields, typed, resolve) {
    const valueMatch = /(\w+)=(\S*)$/.exec(typed);
    if (valueMatch) {
        const field = fields.find(f => f.name === valueMatch[1]);
        if (!field) {
            return [];
        }
        return valueEntries(await valuesFor(field.kind, resolve), valueMatch[2]?.length ?? 0, `${valueMatch[1]} value`);
    }
    const replace = lastWord(typed).length;
    const out = [];
    const positional = fields[0];
    if (positional && positional.kind.tag === 'enum') {
        out.push(...valueEntries(positional.kind.values, replace, positional.name));
    }
    for (const f of fields.slice(1)) {
        out.push({ label: `${f.name}=`, insertText: `${f.name}=`, replace, kind: 'flag', detail: f.optional ? 'optional flag' : 'flag' });
    }
    return out;
}
/** The entries for the command argument the cursor is in (see `argContext`), or none. */
async function argumentEntries(linePrefix, projectSigs, resolve) {
    const ctx = argContext(linePrefix);
    if (!ctx) {
        return [];
    }
    const param = paramsFor(ctx.command, projectSigs)?.[ctx.argIndex];
    if (!param) {
        return [];
    }
    if (param.kind.tag === 'flags') {
        return flagEntries(param.kind.fields, ctx.typed, resolve);
    }
    return valueEntries(await valuesFor(param.kind, resolve), lastWord(ctx.typed).length, param.name);
}
/** The trigger characters of argument completion. */
exports.ARGUMENT_TRIGGER_CHARACTERS = ['{', '=', ' ', '#', ':'];
// ── Signature hover ──────────────────────────────────────────────────────────
function formatKind(kind) {
    switch (kind.tag) {
        case 'enum': return kind.values.join('|');
        case 'dynamic': return `@${kind.source}`;
        case 'flags': return `flags{${kind.fields.map(f => `${f.name}${f.optional ? '?' : ''}: ${formatKind(f.kind)}`).join(', ')}}`;
        default: return kind.tag;
    }
}
/** `\cmd(name?: kind, …)`, the signature shown on hover. */
function formatSignature(command, params) {
    return `${command}(${params.map(p => `${p.name}${p.optional ? '?' : ''}: ${formatKind(p.kind)}`).join(', ')})`;
}
// ── Inputs hosts read ────────────────────────────────────────────────────────
/**
 * The forest from `forester query all`'s JSON: an array of trees (current forester)
 * or an object keyed by address (older releases). Anything else is no forest.
 */
function forestFromQuery(json) {
    const tree = (uri, raw) => {
        if (typeof raw !== 'object' || raw === null) {
            return null;
        }
        const r = raw;
        const str = (v) => (typeof v === 'string' ? v : null);
        const metas = typeof r['metas'] === 'object' && r['metas'] !== null ? r['metas'] : undefined;
        return { uri, title: str(r['title']), taxon: str(r['taxon']), metas };
    };
    const trees = Array.isArray(json)
        ? json.map(raw => tree(typeof raw?.uri === 'string' ? raw.uri : '', raw))
        : typeof json === 'object' && json !== null
            ? Object.entries(json).map(([uri, raw]) => tree(uri, raw))
            : [];
    return trees.filter((t) => t !== null && t.uri !== '');
}
/** The link patterns a `.forester-links.json` enables: its custom ones, plus the builtins unless it turns them off. */
function activeLinkPatterns(config) {
    if (typeof config !== 'object' || config === null) {
        return exports.BUILTIN_LINK_PATTERNS;
    }
    const c = config;
    const custom = Array.isArray(c.customPatterns)
        ? c.customPatterns.filter((p) => typeof p === 'object' && p !== null
            && typeof p.pattern === 'string' && p.pattern !== ''
            && typeof p.closingChar === 'string' && typeof p.triggerChar === 'string')
        : [];
    return c.includeBuiltins === false ? custom : [...exports.BUILTIN_LINK_PATTERNS, ...custom];
}
