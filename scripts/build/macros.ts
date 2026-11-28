/**
 * macros.ts — the one parser for `trees/base-macros.tree`.
 *
 * Forester macro definitions look like
 *
 *   \def\Hom{#{\operatorname{\textrm{Hom}}}}
 *   \def\LT{\notation{<addr>}{\operatorname{\textrm{LT}}}}
 *   \def\Lim[arg1]{\operatorname{\textrm{lim}}_{\arg1}}
 *
 * and several tools in this repo need to read them: `scripts/latex-shims.ts`
 * (generates the LaTeX `\providecommand` counterparts), `scripts/build/macro-index.ts`
 * (the handrolled-expansion check), and — still on their own copies, to be folded in
 * later — `scripts/build/stages/notation-registry.ts` and
 * `scripts/template-manifest.ts`.
 *
 * Brace scanning is escape-aware (`\{` and `\}` are literals, not delimiters), which
 * matters for bodies like `\def\brc[x]{#{{\mathopen{}\left\{\x\right\}\mathclose{}}}}`.
 */

export interface MacroDef {
  /** Macro name without the leading backslash, e.g. `Hom`. */
  readonly name: string;
  /** Declared parameter names, e.g. `["arg1"]` for `\def\Lim[arg1]{…}`. */
  readonly args: readonly string[];
  /** Raw body text between the outermost braces, wrapper included. */
  readonly body: string;
}

/**
 * Index of the `}` closing the `{` at `open`. Throws on an unbalanced source rather
 * than returning a sentinel — every caller here treats that as unrecoverable.
 */
export function matchBrace(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\\") {
      i += 1; // an escaped delimiter is a literal — skip the pair
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}" && (depth -= 1) === 0) return i;
  }
  throw new Error(`unbalanced braces at offset ${open}`);
}

/** Every `\def\name[a][b]{body}` in a tree source, in source order. */
export function parseDefs(src: string): readonly MacroDef[] {
  const defs: MacroDef[] = [];
  const head = /\\def\\([A-Za-z][A-Za-z0-9-]*)((?:\[[A-Za-z0-9]+\])*)\{/g;
  for (let m = head.exec(src); m !== null; m = head.exec(src)) {
    const open = m.index + m[0].length - 1;
    let close: number;
    try {
      close = matchBrace(src, open);
    } catch {
      continue; // malformed definition — skip it rather than abandoning the file
    }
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
export function unwrap(body: string): string {
  const trimmed = body.trim();
  if (trimmed.startsWith("#{") && matchBrace(trimmed, 1) === trimmed.length - 1) {
    return trimmed.slice(2, -1).trim();
  }
  if (trimmed.startsWith(String.raw`\notation{`)) {
    const idEnd = matchBrace(trimmed, String.raw`\notation`.length);
    const bodyOpen = trimmed.indexOf("{", idEnd + 1);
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
export function positionalBody(def: MacroDef, body: string): string {
  return def.args.reduce((acc, arg, i) => acc.replaceAll(`\\${arg}`, `#${i + 1}`), body);
}

/** The notation address a macro is annotated with, if any: `\notation{<addr>}{…}` → `<addr>`. */
export function notationAddr(body: string): string | null {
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
export function stripComments(src: string): string {
  return src
    .split("\n")
    .map((line) => {
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] === "\\") {
          i += 1;
          continue;
        }
        if (line[i] === "%") return line.slice(0, i);
      }
      return line;
    })
    .join("\n");
}
