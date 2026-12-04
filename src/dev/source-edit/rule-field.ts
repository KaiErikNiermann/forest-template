/*
 * How a formula looks while it is edited in a rule (infrule.ts), in one place,
 * so the symbol arena (which compares the editor's rendering with LaTeX's and
 * KaTeX's) draws exactly what the editor draws.
 */

import { MathfieldElement } from "mathlive";
import { addStyles } from "./core";
import { adoptFieldStyles, systemKeyboard, wordKeys } from "./math";

/*
 * Inside a rule's field, text in math (\text{or}) is set as the drawing sets
 * it, in Libertinus Serif (the LaTeX preamble's text face), not MathLive's UI
 * font.
 */
// \texttt is text too (.ML__text.ML__tt): it keeps the math typewriter face (math.ts FIELD_CSS).
// An empty slot holding the caret looks like a focused cell (MathLive draws no caret there).
// 0.3em of padding round a formula, all of it below: MathLive's line box already
// leaves room above for tall glyphs, so the ink sits centred in the outline
// (measured on e_1 \times e_2: 24 device px above, 10 below at DPR 2 with the
// space split 0.2/0.1). A fraction's numerator rises past that room, so a
// cell holding one keeps 0.2em above and 0.1em below; the cell's height is
// the same either way.
// A caret only in the field that has focus: one focused from inside another
// field's key handling can draw its caret without taking the keys.
const RULE_FIELD_CSS = `.ML__text:not(.ML__tt) { font-family: "Libertinus Serif", serif; }
.ML__placeholder { color: transparent; opacity: 1; border-radius: 2px; box-shadow: inset 0 0 0 1px var(--cell-line); }
.ML__placeholder-selected { background: var(--cell-focus); box-shadow: inset 0 0 0 1px var(--cell-focus-line); }
[part="content"] { padding-block: 0 0.3em; }
[part="content"]:has(.ML__mfrac) { padding-block: 0.2em 0.1em; }
:host(:not(:focus-within)) :is(.ML__caret, .ML__text-caret, .ML__latex-caret) { display: none; }`;
let ruleFieldSheet: CSSStyleSheet | null = null;

/** Give a mounted field the page's math fonts and the rule editor's text face. */
export const styleRuleField = (field: MathfieldElement): void => {
  adoptFieldStyles(field);
  const root = field.shadowRoot;
  if (root === null) return;
  ruleFieldSheet ??= (() => { const sheet = new CSSStyleSheet(); sheet.replaceSync(RULE_FIELD_CSS); return sheet; })();
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, ruleFieldSheet];
};


/** The class a rule field carries. */
export const RULE_FIELD_CLASS = "dev-rules-math";

let styled = false;
/** A rule field's size and surface on the page: the field's own look, whatever holds it (the editor, the symbol arena). */
export const addRuleFieldStyles = (): void => {
  if (styled) return;
  styled = true;
  addStyles(String.raw`
/* Formulas on no surface of their own, as tight as the drawing (MathLive's own padding and line height off). */
math-field.dev-rules-math {
  min-inline-size: 1ch; padding: 0 1px; font-size: 1em; line-height: 1;
  border: 0; border-radius: var(--radius-sm, 3px); background: transparent; color: var(--text-color, #1b1b21);
  --caret-color: var(--link-color, #174d8b); --selection-background-color: color-mix(in srgb, var(--link-color, #174d8b) 20%, transparent);
  /* MathLive tints the structure that holds the caret (\\operatorname{ap}, a fraction); in a cell that reads as a selection. */
  --contains-highlight-background-color: transparent;
  /* …and every text run in math (\\texttt, \\text) in a focused field: --highlight-text in its light theme, --text-highlight-background-color in its dark one (60% there). */
  --highlight-text: transparent; --text-highlight-background-color: transparent;
}
/* As tight as the drawing; the content may overflow, so a fraction's numerator is not cut at the top (its ink rises past the layout box). */
math-field.dev-rules-math::part(container) { padding: 0; line-height: 1; overflow: visible; }
/* The vertical padding is the field's own sheet's (RULE_FIELD_CSS): it depends on what the formula holds. */
math-field.dev-rules-math::part(content) { padding-inline: 0; line-height: 1; overflow: visible; }
/*
 * A cell's look, one set for every cell (premise, conclusion, label, a term of
 * a stack, a cell of a nested rule) and for MathLive's own empty slots inside
 * a formula (a fraction's numerator): nothing at rest, a faint tint on hover,
 * a tint and a hairline when focused, a faint outline when empty.
 */
math-field.dev-rules-math {
  --cell-line: color-mix(in srgb, var(--text-color, #1b1b21) 30%, transparent);
  --cell-hover: color-mix(in srgb, var(--text-color, #1b1b21) 5%, transparent);
  --cell-focus: color-mix(in srgb, var(--link-color, #174d8b) 10%, transparent);
  --cell-focus-line: color-mix(in srgb, var(--link-color, #174d8b) 45%, transparent);
}
math-field.dev-rules-math:hover:not(:focus-within) { background: var(--cell-hover); }
math-field.dev-rules-math--empty { min-inline-size: 1.5em; min-block-size: 1.1em; outline: 1px solid var(--cell-line); }
math-field.dev-rules-math:focus-within { background: var(--cell-focus); outline: 1px solid var(--cell-focus-line); }
math-field.dev-rules-math::part(virtual-keyboard-toggle), math-field.dev-rules-math::part(menu-toggle) { display: none; }
`);
};

/** A rule field holding `tex`, with the forest's macros, styled once mounted; `mounted` runs after. */
export const createRuleField = (tex: string, macros: Readonly<Record<string, unknown>>, mounted?: () => void): MathfieldElement => {
  const field = new MathfieldElement();
  field.className = RULE_FIELD_CLASS;
  queueMicrotask(() => {
    field.macros = { ...field.macros, ...macros } as typeof field.macros;
    field.value = tex;
    styleRuleField(field);
    wordKeys(field);
    systemKeyboard(field);
    mounted?.();
  });
  return field;
};
