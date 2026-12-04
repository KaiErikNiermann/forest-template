/**
 * Macros written with their arguments filled in (TASK-1.24).
 *
 * A macro whose `%! sig` (parsed by @forester/core's sig.ts) gives it a block role
 * and at least one parameter is offered by the page's block palette; choosing it
 * opens a form with one field per parameter, and the call is written from what
 * the form holds. The same form edits the arguments of a call already in a tree.
 *
 * Each argument is checked against its parameter's kind before anything is
 * written: an enum value from its list, a number, a single token for a dynamic
 * source (a tree address for `@tree-id`), a flag string that core's
 * validateFlags accepts, and for content and opaque text, braces that balance
 * (core's matchBrace), since an unbalanced one would end the argument early.
 * An optional argument may be empty; it is written as `{}`.
 *
 * A call's arguments are read from its source: forester takes as arguments the
 * groups written straight after the command name, square ones first
 * (from-syntax.ts readApplication), and a signature counts only the braced and
 * raw (`!{…}`) ones, in order (core's completion.ts argContext).
 */

import { matchBrace, rawGroupEnd, validateFlags, type Param, type Sig } from "@forester/core";
import type { AstNode, Range } from "./ast";
import type { Insertable } from "./insertions";

/** A tree address as forester writes one (letters, digits, `.`, `_`, `-`), as @forester/core's renamePlan checks it. */
export const ADDRESS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The block macros the palette offers with a form: block role, parameters, content that is text or opaque, and
 * no entry in `handMade` (the catalogue's own, which open in an editor of their own: \codeblock, \infrule, …).
 */
export const macroInsertables = (sigs: ReadonlyMap<string, Sig>, handMade: readonly Insertable[]): Insertable[] => {
  const own = new Set(handMade.flatMap((i) => [i.name, i.kind]));
  return [...sigs.values()].flatMap((sig): Insertable[] => {
    const name = sig.command.slice(1);
    if (sig.role?.flow !== "block" || sig.params.length === 0 || own.has(name) || !freeContent(sig.role.contains)) return [];
    return [{ name, kind: name, label: labelOf(name), template: `\\${name}${"{}".repeat(sig.params.length)}`, focus: null, takes: "args", params: sig.params }];
  });
};

/**
 * Whether a body that may hold `contains` can be typed into a form's text field: opaque (null), or prose and
 * blocks. A macro whose body must be particular children (\\cols-ratio's two \\col) is built by its own editor.
 */
const freeContent = (contains: readonly string[] | null): boolean =>
  contains === null || contains.every((c) => c.startsWith("@"));

/** A macro's name as a palette label: `d3inline` → "D3inline", `cols-ratio` → "Cols ratio". */
const labelOf = (name: string): string => {
  const words = name.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Why `value` is not a valid argument for `param`, or null when it is. */
export const argProblem = (param: Param, value: string): string | null => {
  const blank = value.trim() === "";
  if (blank && param.optional) return null;
  const kind = param.kind;
  switch (kind.tag) {
    case "content":
    case "opaque": {
      return matchBrace(`{${value}}`, 0) === value.length + 1 ? null : `${param.name}: the braces do not balance`;
    }
    case "enum": {
      return kind.values.includes(value) ? null : `${param.name}: one of ${kind.values.join(", ")}`;
    }
    case "number": {
      return /^-?\d+(?:\.\d+)?$/.test(value.trim()) ? null : `${param.name}: a number`;
    }
    case "dynamic": {
      if (blank) return `${param.name}: needed`;
      if (kind.source === "tree-id" && !ADDRESS.test(value)) return `${param.name}: a tree address`;
      return /^[^\s{}]+$/.test(value) ? null : `${param.name}: one word, no braces or spaces`;
    }
    case "flags": {
      const { diagnostics } = validateFlags(kind.fields, value, param.name);
      const tokens = value.trim().split(/\s+/).filter(Boolean);
      // The first field is the bareword; the rest are written key=value.
      const given = (name: string, i: number): boolean => (i === 0 ? tokens.some((t) => !t.includes("=")) : tokens.some((t) => t.startsWith(`${name}=`)));
      const missing = kind.fields.find((f, i) => !f.optional && !given(f.name, i));
      const problem = diagnostics[0]?.message ?? (missing === undefined ? null : `${missing.name} is needed`);
      return problem === null ? null : `${param.name}: ${problem}`;
    }
  }
};

/** The problems with `values` as the arguments of `params`, one per argument that has one. */
export const argProblems = (params: readonly Param[], values: readonly string[]): string[] => {
  if (values.length !== params.length) return [`expected ${params.length} arguments, got ${values.length}`];
  return params.flatMap((p, i) => {
    const problem = argProblem(p, values[i]!);
    return problem === null ? [] : [problem];
  });
};

/** The source of `\name` called with `values`: each argument in its braces, scalars trimmed. */
export const macroCall = (name: string, params: readonly Param[], values: readonly string[]): string =>
  `\\${name}${params.map((p, i) => `{${scalar(p) ? values[i]!.trim() : values[i]!}}`).join("")}`;

const scalar = (p: Param): boolean => p.kind.tag !== "content" && p.kind.tag !== "opaque";

/** One argument of a call as written: the range of what is inside its delimiters, in the source's string offsets. */
export interface WrittenArg {
  readonly inner: Range;
  readonly raw: boolean;
}

/**
 * The braced and raw arguments of the call `node` (an application, `\name` first), in order; square ones are
 * skipped. Read from `source` (the file `node` was parsed from), where they follow the name with nothing between.
 */
export const argsOf = (source: string, node: AstNode): WrittenArg[] => {
  const head = /^\\[^\s{}[\]()!#%\\]+/.exec(source.slice(node.range.start, node.range.end));
  if (head === null) return [];
  const out: WrittenArg[] = [];
  for (let at = node.range.start + head[0].length; at < node.range.end;) {
    const ch = source[at];
    if (ch === "[") {
      const close = source.indexOf("]", at);
      if (close === -1) break;
      at = close + 1;
    } else if (ch === "{") {
      const close = matchBrace(source, at);
      if (close === null) break;
      out.push({ inner: { start: at + 1, end: close }, raw: false });
      at = close + 1;
    } else if (ch === "!" && source[at + 1] === "{") {
      const end = rawGroupEnd(source, at);
      if (end === null) break;
      out.push({ inner: { start: at + 2, end: end - 1 }, raw: true });
      at = end;
    } else break;
  }
  return out;
};

/** The arguments of the call `node` as text, padded with empty ones up to `count` (an optional argument left off). */
export const argValues = (source: string, node: AstNode, count: number): string[] => {
  const written = argsOf(source, node).map((a) => source.slice(a.inner.start, a.inner.end));
  return Array.from({ length: count }, (_, i) => written[i] ?? "");
};
