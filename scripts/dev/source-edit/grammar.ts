/*
 * Editing \grammar drawings visually: the simplebnf table they set, as cells.
 *
 * Double-click (on a touch screen, double-tap) a grammar: its `\grammar` call
 * (span.tex-block, its source span) opens in place as simplebnf lays it out,
 * one row per alternative, the columns shared by every production: the
 * category (sans), the metavariable (math), the relation (::=), the
 * alternative (typewriter text, math in $…$), the annotation (grey italic).
 * The editor behaves as the rule editor does (cell-editor.ts): Tab walks the
 * cells in reading order; Enter in a cell opens a compass of insertions
 * (alternatives above and below, a production above or below one arrow
 * further); Backspace in an empty cell arms the removal of its alternative, or
 * from an empty metavariable its production, and a second press removes it;
 * right-click moves or deletes. Every change is a splice of the body
 * (scripts/build/prose/bnf.ts), so what was not touched keeps its bytes.
 */

import type { MathfieldElement } from "mathlive";
import {
  insertAlternative, insertProduction, parseGrammar, removeAlternative, removeProduction, setAnnotation, setCategory, setCell,
  swapAlternatives, swapProductions,
  type Alternative, type Grammar, type Production,
} from "../../build/prose/bnf";
import { mergeTexEdit } from "../../build/source-span";
import { unbalancedGroup } from "../../build/prose/forester-groups";
import { addStyles } from "./core";
import {
  armOrRemove, change, closeButtons, erasesEmpty, fieldMacros, focusIfAsked, menuOn, openCompass, plainEnter, registerCellEditor,
  textCell, walkOnMoveOut, type CallParts, type CellSession, type Chip, type MenuItem,
} from "./cell-editor";
import { DEFEQ_EDITOR } from "./defeq";
import { createRuleField } from "./rule-field";

type Session = CellSession<Grammar>;

/** The body of a `\grammar{…}` call (or its raw form), when that is the whole call. */
const splitGrammar = (call: string): CallParts | null => {
  const m = /^\\grammar\s*!?\{/.exec(call);
  if (m === null || !call.endsWith("}")) return null;
  return { open: m[0], body: call.slice(m[0].length, -1), close: "}", raw: m[0].includes("!") };
};

/** A cell's place, to find it again after a redraw: production `p`, alternative `a`, and which cell. */
type Slot = "meta" | "category" | "expr" | "annotation";
const key = (p: number, slot: Slot, a = 0): string => (slot === "meta" || slot === "category" ? `p${p}/${slot}` : `p${p}/a${a}/${slot}`);

/** What an empty cell writes so the source stays valid: an empty group (simplebnf skips a blank alternative, not `{}`). */
const EMPTY = "{}";

/*
 * The faces simplebnf's columns are set in (\grammar's tabularray spec):
 * column 1 \sffamily (Libertinus Sans, falling back to the UI sans where the
 * page has no Libertinus Sans), column 4 \ttfamily (Inconsolata, as the
 * preamble loads it), column 5 \itshape in grey.
 */
const SANS_FACE = `.ML__text:not(.ML__tt) { font-family: "Libertinus Sans", var(--body-font-stack, system-ui, sans-serif); }`;
const MONO_FACE = `.ML__text:not(.ML__tt) { font-family: var(--math-mono-font, "Inconsolata", monospace); font-size: calc(var(--math-mono-scale, 1) * 1em); }`;
const NOTE_FACE = `.ML__text:not(.ML__tt) { font-family: "Libertinus Serif", serif; font-style: italic; }`;

const production = (s: Session, p: number): Production | undefined => s.doc.productions[p];
const alternative = (s: Session, p: number, a: number): Alternative | undefined => production(s, p)?.alternatives[a];

/** Insert with `make`, then focus the cell `landing` in the redrawn panel. */
const insertThen = (s: Session, landing: string, make: () => ReturnType<typeof insertProduction>): void => {
  s.focusAfter = landing;
  change(s, [make()]);
};

const newAlternative = (s: Session, p: number, at: number): void => {
  insertThen(s, key(p, "expr", at), () => insertAlternative(s.doc, p, at, ""));
};

const newProduction = (s: Session, at: number): void => {
  insertThen(s, key(at, "meta"), () => insertProduction(s.doc, at, "", null, ""));
};

/** Enter in an alternative's cells: alternatives above and below, productions one arrow further; the annotation to the right. */
const alternativeChips = (s: Session, p: number, a: number, slot: Slot): Chip[] => [
  { direction: "up", label: "Alternative above", run: () => { newAlternative(s, p, a); } },
  { direction: "down", label: "Alternative below", run: () => { newAlternative(s, p, a + 1); } },
  { direction: "up", far: true, label: "Production above", run: () => { newProduction(s, p); } },
  { direction: "down", far: true, label: "Production below", run: () => { newProduction(s, p + 1); } },
  ...(slot === "expr"
    ? [{ direction: "right" as const, label: "Annotation", run: () => { s.panel.querySelector<HTMLElement>(`[data-path="${key(p, "annotation", a)}"]`)?.focus(); } }]
    : []),
];

/** Enter in a production's left-hand side: productions above and below, its first alternative to the right. */
const productionChips = (s: Session, p: number): Chip[] => [
  { direction: "up", label: "Production above", run: () => { newProduction(s, p); } },
  { direction: "down", label: "Production below", run: () => { newProduction(s, p + 1); } },
  { direction: "right", label: "Alternative", run: () => { newAlternative(s, p, 0); } },
];

/** The keys every grammar cell takes: Enter opens its compass; Backspace in an empty one arms, then removes, what it stands for. */
const cellKeys = (s: Session, field: MathfieldElement, p: number, a: number, slot: Slot) => (e: KeyboardEvent): boolean => {
  if (erasesEmpty(field, e) && (slot === "expr" || slot === "meta")) {
    e.preventDefault();
    e.stopPropagation();
    if (slot === "expr") {
      const row = field.closest<HTMLElement>(".dev-grammar-alt") ?? field;
      armOrRemove(s, row, () => (production(s, p)?.alternatives.length ?? 0) > 1 ? removeAlternative(s.doc, p, a) : null);
    } else {
      const block = field.closest<HTMLElement>(".dev-grammar-production") ?? field;
      armOrRemove(s, block, () => s.doc.productions.length > 1 ? removeProduction(s.doc, p) : null);
    }
    return true;
  }
  if (s.armed !== null && !["Shift", "Control", "Alt", "Meta"].includes(e.key)) { s.armed.classList.remove("dev-rules-armed"); s.armed = null; }
  if (!plainEnter(e)) return false;
  e.preventDefault();
  e.stopPropagation();
  const lhs = slot === "meta" || slot === "category";
  openCompass(s, field, lhs ? productionChips(s, p) : alternativeChips(s, p, a, slot), "down");
  return true;
};

/** A cell: its path, focus after a structural change, arrows walking on, the grammar's keys. */
const wire = (s: Session, field: MathfieldElement, p: number, a: number, slot: Slot): MathfieldElement => {
  field.dataset["path"] = key(p, slot, a);
  field.classList.add(`dev-grammar-${slot}`);
  walkOnMoveOut(s, field);
  queueMicrotask(() => { focusIfAsked(s, field); });
  return field;
};

const metaCell = (s: Session, p: number, prod: Production): MathfieldElement => {
  const field = createRuleField(prod.meta.text, fieldMacros(), () => { focusIfAsked(s, field); });
  field.setAttribute("aria-label", "Metavariable");
  if (prod.meta.text === "") field.classList.add("dev-rules-math--empty");
  field.addEventListener("input", () => { field.classList.toggle("dev-rules-math--empty", field.value.trim() === ""); });
  field.addEventListener("change", () => {
    const now = production(s, p);
    if (now === undefined) return;
    const next = field.value.trim() === "" ? EMPTY : mergeTexEdit(now.meta.text, field.value);
    if (next !== now.meta.text) change(s, [setCell(now.meta, next)], false);
  });
  field.addEventListener("keydown", (e) => { cellKeys(s, field, p, 0, "meta")(e); }, { capture: true });
  return wire(s, field, p, 0, "meta");
};

const categoryCell = (s: Session, p: number, prod: Production): MathfieldElement => {
  const field = textCell(prod.category?.text ?? "", "dev-grammar-text", "Category", SANS_FACE, (next) => {
    const now = production(s, p);
    if (now !== undefined && next !== (now.category?.text ?? "")) change(s, [setCategory(now, next === "" ? null : next)], false);
  }, (f, e) => cellKeys(s, f, p, 0, "category")(e));
  return wire(s, field, p, 0, "category");
};

const exprCell = (s: Session, p: number, a: number, alt: Alternative): MathfieldElement => {
  const field = textCell(alt.expr.text, "dev-grammar-text", "Alternative", MONO_FACE, (next) => {
    const now = alternative(s, p, a);
    if (now !== undefined && next !== now.expr.text) change(s, [setCell(now.expr, next === "" ? EMPTY : next)], false);
  }, (f, e) => cellKeys(s, f, p, a, "expr")(e));
  return wire(s, field, p, a, "expr");
};

const annotationCell = (s: Session, p: number, a: number, alt: Alternative): MathfieldElement => {
  const field = textCell(alt.annotation?.text ?? "", "dev-grammar-text", "Annotation", NOTE_FACE, (next) => {
    const now = alternative(s, p, a);
    if (now !== undefined && next !== (now.annotation?.text ?? "")) change(s, [setAnnotation(now, next === "" ? null : next)], false);
  }, (f, e) => cellKeys(s, f, p, a, "annotation")(e));
  return wire(s, field, p, a, "annotation");
};

/** simplebnf's relation symbols, as \grammar maps them (trees/base-macros.tree). */
const RELATION: Readonly<Record<string, string>> = { "->": "→", ":in:": "∈" };

const defeq = (): HTMLElement => {
  const symbol = document.createElement("span");
  symbol.className = "dev-grammar-defeq";
  symbol.setAttribute("role", "img");
  symbol.setAttribute("aria-label", "::=");
  for (let column = 0; column < 2; column += 1) {
    const dots = document.createElement("span");
    dots.className = "dev-grammar-dots";
    dots.setAttribute("aria-hidden", "true");
    for (const where of ["top", "bottom"] as const) {
      const dot = document.createElement("span");
      dot.className = `dev-grammar-dot dev-grammar-dot--${where}`;
      dots.append(dot);
    }
    symbol.append(dots);
  }
  const equals = document.createElement("span");
  equals.setAttribute("aria-hidden", "true");
  equals.textContent = "=";
  symbol.append(equals);
  return symbol;
};

const productionMenu = (s: Session, p: number): readonly MenuItem[] => {
  const count = s.doc.productions.length;
  return [
    { label: "Move up", run: p === 0 ? null : () => { change(s, swapProductions(s.doc, p, p - 1)); } },
    { label: "Move down", run: p === count - 1 ? null : () => { change(s, swapProductions(s.doc, p, p + 1)); } },
    { label: "Add a production after", run: () => { newProduction(s, p + 1); } },
    { label: "Delete production", run: count === 1 ? null : () => { change(s, [removeProduction(s.doc, p)]); } },
  ];
};

const alternativeMenu = (s: Session, p: number, a: number): readonly MenuItem[] => {
  const count = production(s, p)?.alternatives.length ?? 0;
  return [
    { label: "Move up", run: a === 0 ? null : () => { change(s, swapAlternatives(s.doc, p, a, a - 1)); } },
    { label: "Move down", run: a === count - 1 ? null : () => { change(s, swapAlternatives(s.doc, p, a, a + 1)); } },
    { label: "Add an alternative after", run: () => { newAlternative(s, p, a + 1); } },
    { label: "Delete alternative", run: count <= 1 ? null : () => { change(s, [removeAlternative(s.doc, p, a)]); } },
  ];
};

/** One production as simplebnf sets it: the left-hand side and the relation on its first row, one row per alternative. */
const drawProduction = (s: Session, p: number, prod: Production): HTMLElement => {
  const block = document.createElement("div");
  block.className = "dev-grammar-production";
  const relation = document.createElement("span");
  relation.className = "dev-grammar-relation";
  if (prod.relation.text === "::=") relation.append(defeq());
  else relation.textContent = RELATION[prod.relation.text] ?? prod.relation.text;
  block.append(categoryCell(s, p, prod), metaCell(s, p, prod), relation);
  // A production with no alternative yet still has a row to type the first in.
  const alts = prod.alternatives.length === 0 ? [null] : prod.alternatives;
  for (const [a, alt] of alts.entries()) {
    const row = document.createElement("div");
    row.className = "dev-grammar-alt";
    if (alt === null) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "dev-grammar-add";
      add.textContent = "Add an alternative";
      add.addEventListener("click", () => { newAlternative(s, p, 0); });
      row.append(add);
    } else {
      row.append(exprCell(s, p, a, alt), annotationCell(s, p, a, alt));
      menuOn(s, row, ".dev-grammar-alt", () => alternativeMenu(s, p, a));
    }
    block.append(row);
  }
  menuOn(s, block, ".dev-grammar-production", () => productionMenu(s, p));
  return block;
};

const draw = (s: Session): void => {
  const table = document.createElement("div");
  table.className = "dev-grammar";
  for (const [p, prod] of s.doc.productions.entries()) table.append(drawProduction(s, p, prod));
  const bar = document.createElement("div");
  bar.className = "dev-rules-actions";
  bar.append(...closeButtons(s));
  s.panel.append(table, bar);
};

export const initGrammarEditor = (): void => {
  registerCellEditor<Grammar>({
    split: splitGrammar, render: draw, what: "This grammar", panelClass: "dev-grammar-panel",
    // Outside \startverb (and a raw body) forester groups (…) and […] too: they must balance.
    parse: (body, raw) => {
      const parsed = parseGrammar(body);
      const verbatim = body.trimStart().startsWith(String.raw`\startverb`);
      const unbalanced = parsed.ok && !raw && !verbatim ? unbalancedGroup(body) : null;
      return unbalanced === null ? parsed : { ok: false, reason: unbalanced };
    },
  });
  addStyles(String.raw`
/*
 * simplebnf's table (\grammar: colspec llcll, prod-sep 5pt) at the drawing's
 * size (10pt scaled 1.3 by dvisvgm: 13pt): five columns every production
 * shares (subgrid), one row per alternative, the productions 5pt apart. The
 * table is centred, as \grammar's center environment sets it.
 */
.dev-grammar {
  display: grid; grid-template-columns: repeat(5, auto); justify-content: safe center; align-items: baseline;
  column-gap: 0.9em; row-gap: 0.38em; font-size: 13pt; overflow-x: auto; padding: 4px;
}
.dev-grammar-production { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; row-gap: 0.1em; align-items: baseline; }
.dev-grammar-production > math-field.dev-grammar-category { grid-column: 1; }
.dev-grammar-production > math-field.dev-grammar-meta { grid-column: 2; }
.dev-grammar-relation { grid-column: 3; font-family: "Euler Math", "Libertinus Serif", serif; }
/* ::= built as the drawing builds it (defeq.ts): two columns of two dots, each centred on a bar of the equals. A column is an empty inline box on the baseline; its dots hang from it by their centres' heights. */
.dev-grammar-dots { display: inline-block; position: relative; inline-size: ${DEFEQ_EDITOR.dot}em; block-size: 0; margin-inline-end: ${DEFEQ_EDITOR.between}em; }
.dev-grammar-dots + .dev-grammar-dots { margin-inline-end: ${DEFEQ_EDITOR.before}em; }
.dev-grammar-dot { position: absolute; inset-inline-start: 0; inline-size: ${DEFEQ_EDITOR.dot}em; block-size: ${DEFEQ_EDITOR.dot}em; border-radius: 50%; background: currentColor; }
.dev-grammar-dot--top { inset-block-end: ${DEFEQ_EDITOR.top - DEFEQ_EDITOR.dot / 2}em; }
.dev-grammar-dot--bottom { inset-block-end: ${DEFEQ_EDITOR.bottom - DEFEQ_EDITOR.dot / 2}em; }
.dev-grammar-alt { display: grid; grid-column: 4 / -1; grid-row: span 1; grid-template-columns: subgrid; align-items: baseline; }
.dev-grammar-production > .dev-grammar-alt:first-of-type { grid-row: 1; }
/* Cells hug their content, as the rule editor's do; the column is as wide as its widest. */
.dev-grammar math-field.dev-rules-math { justify-self: start; }
math-field.dev-grammar-annotation { color: color-mix(in srgb, var(--text-color, #1b1b21) 55%, transparent); }
/* An empty category or annotation is out of sight until its production is worked on; still a Tab stop. */
.dev-grammar-production:not(:focus-within, :hover) :is(math-field.dev-grammar-category, math-field.dev-grammar-annotation).dev-rules-math--empty { opacity: 0; }
.dev-grammar-add {
  grid-column: 1 / -1; justify-self: start; padding: 2px 6px; font: 0.8125rem/1.4 var(--body-font-stack, system-ui, sans-serif);
  color: var(--muted-color, #6b6b76); background: transparent; border: 1px dashed currentColor; border-radius: var(--radius-sm, 3px); cursor: pointer;
}
`);
};
