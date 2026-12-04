/*
 * The inference-rule subset of mathpar, as the forest writes it inside
 * `\infrule{…}` (TASK-18): parsed with the position of every piece, and edited
 * by splicing the original text, so whatever an edit does not touch stays byte
 * for byte as the author wrote it (the "exact printing" law of biparsers:
 * printing an unedited parse gives the text back).
 *
 * The subset (every \infrule in the forest on 2026-11-27, 103 of 104; the
 * other is a `...` placeholder):
 *
 *   body     := ws figure? prefix? rule (ws `\and` ws rule)* ws
 *   figure   := `\rulefig{` keys `}`                  frame, caption, form box (tex/infrules.sty)
 *   prefix   := `\mprset{…}`                         kept as written
 *   rule     := `\inferrule` `*`? (`[` `right=` name `]`)? `{` lines `}` `{` lines `}`
 *   lines    := line (`\\` line)*                     premises, or the conclusion
 *   line     := ws (rule (sep rule)* | math) ws        sep: whitespace, `\quad`
 *
 * A line that holds `\inferrule` at its top level is a row of nested rules (a
 * derivation tree); any other line is one formula, kept as TeX text.
 */

import { indentAt, setText, type Span, type Splice } from "./splice";

export { applySplices, setText, type Span, type Splice } from "./splice";

export interface MathItem {
  readonly kind: "math";
  /** The formula, without the whitespace around it. */
  readonly text: string;
  readonly span: Span;
  /** When the item is a stack (STACK_OPEN … STACK_CLOSE): its terms, top to bottom. */
  readonly stack?: readonly Cell[];
}

/** One term of a stack: its text without the whitespace around it. */
export interface Cell {
  readonly text: string;
  readonly span: Span;
}

/*
 * A stack: terms set directly above one another over one premise, in a
 * bottom-aligned column, so "above" means above that premise and not centred
 * over the whole row as a new mathpar row is. It is one mathpar item, braced
 * so mathpar does not split it at the column's \\.
 */
export const STACK_OPEN = String.raw`{\begin{array}[b]{@{}c@{}}`;
export const STACK_CLOSE = String.raw`\end{array}}`;

/** The terms of a stack item, or undefined when `text` (at `start` in the body) is not one. */
const stackOf = (body: string, start: number, text: string): Cell[] | undefined => {
  if (!text.startsWith(STACK_OPEN) || !text.endsWith(STACK_CLOSE)) return undefined;
  const from = start + STACK_OPEN.length;
  const to = start + text.length - STACK_CLOSE.length;
  return splitLines(body, from, to).map((part) => {
    const a = skipSpace(body, part.start);
    let b = part.end;
    while (b > a && /\s/.test(body[b - 1]!)) b -= 1;
    return { text: body.slice(a, b), span: { start: a, end: b } };
  });
};

export interface RuleItem {
  readonly kind: "rule";
  readonly rule: Rule;
}

export type Item = MathItem | RuleItem;

export interface Line {
  readonly items: readonly Item[];
  /** The line's text between its separators, whitespace included. */
  readonly span: Span;
}

export interface Lines {
  readonly lines: readonly Line[];
  /** Inside the braces. */
  readonly span: Span;
}

export interface Rule {
  readonly star: boolean;
  /** The `right=` label, its text without the key; null when the rule has none. */
  readonly name: { readonly text: string; readonly span: Span } | null;
  /** The `[…]` options, brackets included; null when there are none. */
  readonly options: Span | null;
  readonly premises: Lines;
  readonly conclusion: Lines;
  readonly span: Span;
}

/** How the group of rules is framed (tex/infrules.sty's \rulefig keys), as the editor sets it. */
export interface Figure {
  /** A border around the rules. */
  readonly frame: boolean;
  /** The caption, as label text (math in $…$); empty for none. */
  readonly caption: string;
  readonly at: "left" | "center" | "right";
  /** The judgment form boxed in a top corner, as math; empty for none. */
  readonly form: string;
  readonly formAt: "left" | "right";
}

/** No \rulefig: bare mathpar, as every rule was before it. */
export const NO_FIGURE: Figure = { frame: false, caption: "", at: "center", form: "", formAt: "right" };

export interface Mathpar {
  readonly text: string;
  /** `\rulefig{…}` before everything else, and what its keys say. */
  readonly figure: { readonly span: Span; readonly value: Figure } | null;
  /** `\mprset{…}` before the first rule, kept as written. */
  readonly prefix: Span | null;
  readonly rules: readonly Rule[];
}

export type ParseResult = { readonly ok: true; readonly value: Mathpar } | { readonly ok: false; readonly reason: string };

class Unsupported extends Error {}

/** The index after the group opening at `open` (`{` or `[`), skipping escaped and nested braces. */
const closeOf = (text: string, open: number): number => {
  const [left, right] = text[open] === "[" ? ["[", "]"] : ["{", "}"];
  let depth = 0;
  let i = open;
  while (i < text.length) {
    const c = text[i];
    if (c === "%") throw new Unsupported("a TeX comment");
    if (c === "\\") { i += 2; continue; }
    // Braces inside options ([right=$\{x\}$]) still nest for the bracket scan.
    if (left === "[" && c === "{") { i = closeOf(text, i); continue; }
    if (c === left) depth += 1;
    else if (c === right) { depth -= 1; if (depth === 0) return i + 1; }
    i += 1;
  }
  throw new Unsupported("an unclosed group");
};

const skipSpace = (text: string, at: number): number => {
  let i = at;
  while (i < text.length && /\s/.test(text[i]!)) i += 1;
  return i;
};

/** Whether `\name` (a control word, not a prefix of a longer one) starts at `at`. */
const word = (text: string, at: number, name: string): boolean =>
  text.startsWith(name, at) && !/[A-Za-z]/.test(text[at + name.length] ?? "");

/** Split `[from, to)` at top-level `\\`, as spans of the parts. */
const splitLines = (text: string, from: number, to: number): Span[] => {
  const parts: Span[] = [];
  let start = from;
  let i = from;
  while (i < to) {
    const c = text[i];
    if (c === "{") { i = closeOf(text, i); continue; }
    if (c === "\\") {
      if (text[i + 1] === "\\") { parts.push({ start, end: i }); start = i + 2; }
      i += 2;
      continue;
    }
    i += 1;
  }
  parts.push({ start, end: to });
  return parts;
};

const parseLine = (text: string, span: Span): Line => {
  const start = skipSpace(text, span.start);
  let end = span.end;
  while (end > start && /\s/.test(text[end - 1]!)) end -= 1;
  if (start >= end) return { items: [], span };
  if (!word(text, start, String.raw`\inferrule`)) {
    const formula = text.slice(start, end);
    const stack = stackOf(text, start, formula);
    return { items: [{ kind: "math", text: formula, span: { start, end }, ...(stack === undefined ? {} : { stack }) }], span };
  }
  // A row of nested rules, spaced by whitespace or \quad.
  const items: Item[] = [];
  let i = start;
  while (i < end) {
    if (!word(text, i, String.raw`\inferrule`)) throw new Unsupported("a premise line that mixes rules and formulas");
    const rule = parseRule(text, i);
    items.push({ kind: "rule", rule });
    i = skipSpace(text, rule.span.end);
    if (word(text, i, String.raw`\quad`)) i = skipSpace(text, i + String.raw`\quad`.length);
  }
  return { items, span };
};

const parseLines = (text: string, open: number): Lines => {
  if (text[open] !== "{") throw new Unsupported("a rule without its premises and conclusion");
  const close = closeOf(text, open);
  const inner = { start: open + 1, end: close - 1 };
  return { lines: splitLines(text, inner.start, inner.end).map((s) => parseLine(text, s)), span: inner };
};

const parseRule = (text: string, at: number): Rule => {
  let i = at + String.raw`\inferrule`.length;
  const star = text[i] === "*";
  if (star) i += 1;
  i = skipSpace(text, i);
  let options: Span | null = null;
  let name: Rule["name"] = null;
  if (text[i] === "[") {
    const end = closeOf(text, i);
    options = { start: i, end };
    const inside = text.slice(i + 1, end - 1);
    const m = /^\s*right\s*=\s*/.exec(inside);
    if (m === null || /,/.test(inside.replaceAll(/\$[^$]*\$/g, ""))) throw new Unsupported(`rule options other than right= (${inside})`);
    let nameEnd = end - 1;
    while (nameEnd > i + 1 + m[0].length && /\s/.test(text[nameEnd - 1]!)) nameEnd -= 1;
    const nameStart = i + 1 + m[0].length;
    name = { text: text.slice(nameStart, nameEnd), span: { start: nameStart, end: nameEnd } };
    i = skipSpace(text, end);
  }
  const premises = parseLines(text, i);
  i = skipSpace(text, premises.span.end + 1);
  const conclusion = parseLines(text, i);
  return { star, name, options, premises, conclusion, span: { start: at, end: conclusion.span.end + 1 } };
};

/** Split `key=value, …` at top-level commas, values without the braces around them (a key alone is `true`). */
const parseKeys = (text: string): Map<string, string> => {
  const keys = new Map<string, string>();
  let depth = 0;
  let from = 0;
  const take = (to: number): void => {
    const part = text.slice(from, to).trim();
    from = to + 1;
    if (part === "") return;
    const eq = part.indexOf("=");
    const key = (eq === -1 ? part : part.slice(0, eq)).trim();
    let value = eq === -1 ? "true" : part.slice(eq + 1).trim();
    if (value.startsWith("{") && closeOf(value, 0) === value.length) value = value.slice(1, -1).trim();
    keys.set(key, value);
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "\\") { i += 1; continue; }
    if (c === "{") depth += 1;
    else if (c === "}") depth -= 1;
    else if (c === "," && depth === 0) take(i);
  }
  take(text.length);
  return keys;
};

const FIGURE_KEYS = new Set(["frame", "caption", "at", "form", "form-at"]);

/** The figure a `\rulefig{…}` argument describes; unknown keys or values are outside the subset (LaTeX would reject them too). */
const figureOf = (args: string): Figure => {
  const keys = parseKeys(args);
  for (const key of keys.keys()) if (!FIGURE_KEYS.has(key)) throw new Unsupported(String.raw`\rulefig key "${key}"`);
  const choice = <T extends string>(key: string, options: readonly T[], fallback: T): T => {
    const v = keys.get(key);
    if (v === undefined) return fallback;
    if (!(options as readonly string[]).includes(v)) throw new Unsupported(String.raw`\rulefig ${key}=${v}`);
    return v as T;
  };
  return {
    frame: choice("frame", ["true", "false"], "true") === "true",
    caption: keys.get("caption") ?? "",
    at: choice("at", ["left", "center", "right"], "center"),
    form: keys.get("form") ?? "",
    formAt: choice("form-at", ["left", "right"], "right"),
  };
};

/** Parse an `\infrule` body; why not, when it is outside the subset. */
export const parseMathpar = (text: string): ParseResult => {
  try {
    let i = skipSpace(text, 0);
    let figure: Mathpar["figure"] = null;
    if (word(text, i, String.raw`\rulefig`)) {
      const open = skipSpace(text, i + String.raw`\rulefig`.length);
      if (text[open] !== "{") throw new Unsupported(String.raw`\rulefig without its argument`);
      const end = closeOf(text, open);
      figure = { span: { start: i, end }, value: figureOf(text.slice(open + 1, end - 1)) };
      i = skipSpace(text, end);
    }
    let prefix: Span | null = null;
    if (word(text, i, String.raw`\mprset`)) {
      const open = skipSpace(text, i + String.raw`\mprset`.length);
      if (text[open] !== "{") throw new Unsupported(String.raw`\mprset without its argument`);
      prefix = { start: i, end: closeOf(text, open) };
      i = skipSpace(text, prefix.end);
    }
    const rules: Rule[] = [];
    while (i < text.length) {
      if (!word(text, i, String.raw`\inferrule`)) throw new Unsupported(`text outside a rule: "${text.slice(i, i + 24)}"`);
      const rule = parseRule(text, i);
      rules.push(rule);
      i = skipSpace(text, rule.span.end);
      if (i >= text.length) break;
      if (!word(text, i, String.raw`\and`)) throw new Unsupported(String.raw`rules not separated by \and`);
      i = skipSpace(text, i + String.raw`\and`.length);
    }
    if (rules.length === 0) throw new Unsupported("no rule");
    return { ok: true, value: { text, figure, prefix, rules } };
  } catch (error) {
    if (error instanceof Unsupported) return { ok: false, reason: error.message };
    throw error;
  }
};

// ---- edits: each is a splice of the text; the result is parsed again by the caller


/** Give `rule` the label `name`, or take its label away (null). */
export const setName = (rule: Rule, name: string | null): Splice => {
  if (name === null) return rule.options === null ? { start: rule.span.start, end: rule.span.start, text: "" } : { ...rule.options, text: "" };
  if (rule.name !== null) return setText(rule.name.span, name);
  // No options yet: \inferrule* takes them (the starred form is the one the forest labels).
  const after = rule.span.start + String.raw`\inferrule`.length;
  return { start: after, end: after + (rule.star ? 1 : 0), text: `*[right=${name}]` };
};

/**
 * Insert a formula as a new item of `lines` before item `index` (lines.length:
 * at the end). With `row`, the separator is `\\\\` (an empty item between),
 * which mathpar sets as the start of a new row of premises.
 */
export const insertLine = (text: string, lines: Lines, index: number, formula: string, row = false): Splice => {
  const filled = lines.lines.filter((l) => l.items.length > 0);
  const inner = indentAt(text, lines.span.start) + "  ";
  const indent = filled.length > 0 ? indentAt(text, filled[0]!.items.length > 0 ? itemStart(filled[0]!) : lines.span.start) : inner;
  const sep = row ? String.raw`\\\\` : String.raw`\\`;
  if (filled.length === 0) {
    // An empty `{ }`: the formula on a line of its own, the closing brace on the next.
    return { ...lines.span, text: `\n${indent}${formula}\n${indentAt(text, lines.span.start)}` };
  }
  if (index >= lines.lines.length) {
    const last = lines.lines.at(-1)!;
    const end = last.items.length > 0 ? itemEnd(last) : last.span.end;
    return { start: end, end, text: ` ${sep}\n${indent}${formula}` };
  }
  const line = lines.lines[index]!;
  const at = line.items.length > 0 ? itemStart(line) : skipSpace(text, line.span.start);
  return { start: at, end: at, text: `${formula} ${sep}\n${indent}` };
};

/** Start a new row of premises after item `index`, holding `formula` (mathpar: an empty item, then the formula). */
export const insertRowAfter = (text: string, lines: Lines, index: number, formula: string): Splice => {
  const line = lines.lines[index]!;
  const end = line.items.length > 0 ? itemEnd(line) : line.span.end;
  const indent = indentAt(text, line.items.length > 0 ? itemStart(line) : lines.span.start);
  return { start: end, end, text: ` ${String.raw`\\\\`}\n${indent}${formula}` };
};

/** Start a new row of premises before item `index`, holding `formula`. */
export const insertRowBefore = (text: string, lines: Lines, index: number, formula: string): Splice => {
  const line = lines.lines[index]!;
  const at = line.items.length > 0 ? itemStart(line) : skipSpace(text, line.span.start);
  return { start: at, end: at, text: `${formula} ${String.raw`\\\\`}\n${indentAt(text, at)}` };
};

/** Put `formula` directly above (or below) term `at` of `item`; a plain premise becomes a stack of two. */
export const stackNext = (item: MathItem, at: number, formula: string, where: "above" | "below"): Splice => {
  if (item.stack === undefined) {
    const [top, bottom] = where === "above" ? [formula, item.text] : [item.text, formula];
    return { ...item.span, text: String.raw`${STACK_OPEN} ${top} \\ ${bottom} ${STACK_CLOSE}` };
  }
  const cell = item.stack[at]!;
  return where === "above"
    ? { start: cell.span.start, end: cell.span.start, text: String.raw`${formula} \\ ` }
    : { start: cell.span.end, end: cell.span.end, text: String.raw` \\ ${formula}` };
};

/** Remove term `at` of a stack; a stack left with one term becomes that plain premise again. */
export const removeStackCell = (item: MathItem, at: number): Splice => {
  const cells = item.stack!;
  if (cells.length <= 2) return { ...item.span, text: cells[at === 0 ? 1 : 0]?.text ?? "" };
  if (at + 1 < cells.length) return { start: cells[at]!.span.start, end: cells[at + 1]!.span.start, text: "" };
  return { start: cells[at - 1]!.span.end, end: cells[at]!.span.end, text: "" };
};

/** Set the `\mprset{…}` before the rules to `options` (e.g. "flushleft"), or remove it (null). */
export const setPrefix = (doc: Mathpar, options: string | null): Splice => {
  if (doc.prefix !== null) {
    if (options === null) return { start: doc.prefix.start, end: doc.rules[0]!.span.start, text: "" };
    return { ...doc.prefix, text: String.raw`\mprset{` + options + "}" };
  }
  const first = doc.rules[0]!;
  if (options === null) return { start: first.span.start, end: first.span.start, text: "" };
  return { start: first.span.start, end: first.span.start, text: `\\mprset{${options}}\n${indentAt(doc.text, first.span.start)}` };
};

/** The options of the `\mprset{…}` before the rules, if any. */
export const prefixOptions = (doc: Mathpar): string | null => {
  if (doc.prefix === null) return null;
  const t = doc.text.slice(doc.prefix.start, doc.prefix.end);
  return t.slice(t.indexOf("{") + 1, -1).trim();
};

/** The `\rulefig{…}` source for `figure`, defaults left out; null when it would say nothing (no frame, caption or form). */
export const figureTex = (figure: Figure): string | null => {
  if (!figure.frame && figure.caption.trim() === "" && figure.form.trim() === "") return null;
  const keys = [
    figure.frame ? null : "frame=false",
    figure.caption.trim() === "" ? null : `caption={${figure.caption.trim()}}`,
    figure.caption.trim() === "" || figure.at === "center" ? null : `at=${figure.at}`,
    figure.form.trim() === "" ? null : `form={${figure.form.trim()}}`,
    figure.form.trim() === "" || figure.formAt === "right" ? null : `form-at=${figure.formAt}`,
  ].filter((k) => k !== null);
  return String.raw`\rulefig{` + keys.join(", ") + "}";
};

/** The figure the body sets: what its `\rulefig` says, or none. */
export const figureSettings = (doc: Mathpar): Figure => doc.figure?.value ?? NO_FIGURE;

/** Set the body's `\rulefig{…}` to `figure` (removing it when it says nothing), before any `\mprset` and the rules. */
export const setFigure = (doc: Mathpar, figure: Figure): Splice => {
  const tex = figureTex(figure);
  const next = doc.prefix?.start ?? doc.rules[0]!.span.start;
  if (doc.figure !== null) {
    if (tex === null) return { start: doc.figure.span.start, end: next, text: "" };
    return { ...doc.figure.span, text: tex };
  }
  if (tex === null) return { start: next, end: next, text: "" };
  return { start: next, end: next, text: `${tex}\n${indentAt(doc.text, next)}` };
};

/** Remove line `index` of `lines` with the `\\` that joined it to its neighbour. */
export const removeLine = (text: string, lines: Lines, index: number): Splice => {
  const line = lines.lines[index]!;
  if (lines.lines.length === 1) return { ...lines.span, text: `\n${indentAt(text, lines.span.start)}` };
  const startOf = (l: Line): number => (l.items.length > 0 ? itemStart(l) : l.span.start);
  const endOf = (l: Line): number => (l.items.length > 0 ? itemEnd(l) : l.span.end);
  // From this formula to the next one's start; the last goes from the end of the one before.
  if (index < lines.lines.length - 1) return { start: startOf(line), end: startOf(lines.lines[index + 1]!), text: "" };
  return { start: endOf(lines.lines[index - 1]!), end: endOf(line), text: "" };
};

/** Add a new rule after rule `index` of `doc` (-1: before the first), labelled `name` (null: no label), with a first premise when given. */
export const insertRule = (doc: Mathpar, index: number, name: string | null, conclusion: string, premise?: string): Splice => {
  const anchor = doc.rules[Math.max(0, index)]!;
  const indent = indentAt(doc.text, anchor.span.start);
  const head = name === null ? String.raw`\inferrule` : String.raw`\inferrule*[right=${name}]`;
  const premises = premise === undefined ? "" : `  ${premise}\n${indent}`;
  const rule = `${head}{\n${indent}${premises}}{\n${indent}  ${conclusion}\n${indent}}`;
  if (index < 0) return { start: anchor.span.start, end: anchor.span.start, text: `${rule}\n${indent}\\and\n${indent}` };
  return { start: anchor.span.end, end: anchor.span.end, text: `\n${indent}\\and\n${indent}${rule}` };
};

/** Remove rule `index` of `doc` with one `\and` next to it. */
export const removeRule = (doc: Mathpar, index: number): Splice => {
  const rule = doc.rules[index]!;
  if (index + 1 < doc.rules.length) return { start: rule.span.start, end: doc.rules[index + 1]!.span.start, text: "" };
  if (index > 0) return { start: doc.rules[index - 1]!.span.end, end: rule.span.end, text: "" };
  return { ...rule.span, text: "" };
};

/** Swap rules `a` and `b` of `doc`: each one's text moves to the other's place; the separators stay. */
export const swapRules = (doc: Mathpar, a: number, b: number): Splice[] => {
  const [x, y] = [doc.rules[a]!, doc.rules[b]!];
  return [
    { ...x.span, text: doc.text.slice(y.span.start, y.span.end) },
    { ...y.span, text: doc.text.slice(x.span.start, x.span.end) },
  ];
};

const itemStart = (line: Line): number => {
  const first = line.items[0]!;
  return first.kind === "math" ? first.span.start : first.rule.span.start;
};

const itemEnd = (line: Line): number => {
  const last = line.items.at(-1)!;
  return last.kind === "math" ? last.span.end : last.rule.span.end;
};

// ---- labels: a label's source (text with $…$ math) and the TeX a text-mode field holds

/** A label's source (`Atom-$\top$`) as TeX for a text-mode field (`\text{Atom-}\top`). */
export const labelToTex = (label: string): string =>
  label.split("$").map((part, i) => {
    if (i % 2 === 1) return part;
    return part === "" ? "" : String.raw`\text{` + part.replaceAll(/([{}])/g, String.raw`\$1`) + "}";
  }).join("");

/** A text-mode field's TeX back as a label's source: \text{…} runs as text, the rest as $…$ math. */
export const texToLabel = (tex: string): string => {
  let out = "";
  let math = "";
  let i = 0;
  const flush = (): void => {
    if (math.trim() !== "") out += `$${math.trim()}$`;
    math = "";
  };
  while (i < tex.length) {
    const m = /^\\text\s*\{/.exec(tex.slice(i));
    if (m === null) { math += tex[i]; i += 1; continue; }
    flush();
    let depth = 1;
    let j = i + m[0].length;
    let text = "";
    while (j < tex.length && depth > 0) {
      const c = tex[j]!;
      if (c === "\\" && (tex[j + 1] === "{" || tex[j + 1] === "}")) { text += tex[j + 1]; j += 2; continue; }
      if (c === "{") depth += 1;
      else if (c === "}") { depth -= 1; if (depth === 0) break; }
      text += c;
      j += 1;
    }
    out += text;
    i = j + 1;
  }
  flush();
  return out;
};
