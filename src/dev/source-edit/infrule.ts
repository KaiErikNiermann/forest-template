/*
 * Editing inference rules visually (TASK-18).
 *
 * Double-click (on a touch screen, double-tap) a rule drawing: the `\infrule`
 * call behind it (span.tex-block, its source span) opens as rules laid out the
 * way mathpar sets them: the premises in a row over a bar, the conclusion
 * under it, the label to the bar's right. Each formula is a MathLive field
 * with the forest's macros; a rule's premises can be added or removed, rules
 * added, removed and reordered, labels set. Every change is a splice of the
 * call's text (src/build/prose/mathpar.ts), so what was not touched keeps
 * its bytes. Save (Ctrl+Enter) writes the call back through
 * /__dev/source-edit; Escape puts the drawing back. A body outside the subset
 * says why and opens nothing.
 */

import type { MathfieldElement } from "mathlive";
import { mergeTexEdit } from "../../build/source-span";
import {
  figureSettings, insertLine, insertRowAfter, insertRowBefore, removeStackCell, stackNext, insertRule, parseMathpar, prefixOptions, removeLine, removeRule, setName,
  setFigure, setPrefix, setText, swapRules,
  type Figure, type Item, type Lines, type MathItem, type Mathpar, type Rule, type Splice,
} from "../../build/prose/mathpar";
import type { GlyphName } from "../icons";
import { unbalancedGroup } from "../../build/prose/forester-groups";
import { addStyles } from "./core";
import {
  armOrRemove, button, change, closeButtons, erasesEmpty, foldToolbar, fieldMacros, focusIfAsked, menuOn, openCompass, plainEnter, registerCellEditor,
  textCell, walkOnMoveOut, type CallParts, type CellSession, type Chip,
} from "./cell-editor";
import { createRuleField } from "./rule-field";

type Session = CellSession<Mathpar>;

/** The call's body, when `call` is `\infrule{…}` (as a whole, nothing after). */
const bodyOf = (call: string): CallParts | null => {
  // \infrule{…}, or its raw form \infrule!{…} (the body is then verbatim; the same subset).
  const m = /^\\infrule\s*!?\{/.exec(call);
  if (m === null || !call.endsWith("}")) return null;
  return { open: m[0], body: call.slice(m[0].length, -1), close: "}", raw: m[0].includes("!") };
};

/** Where a formula is: the top rule, then (part, line, item) steps down through nested rules. */
interface Path {
  readonly rule: number;
  /** `cell`: a term of a stack item (top to bottom). */
  readonly steps: readonly { readonly part: "premises" | "conclusion"; readonly line: number; readonly item: number; readonly cell?: number }[];
}

/** The rule at `path` in the current parse (a top rule when it has no steps). */
const ruleAt = (doc: Mathpar, path: Path): Rule | undefined => {
  if (path.steps.length === 0) return doc.rules[path.rule];
  const item = itemAt(doc, path);
  return item?.kind === "rule" ? item.rule : undefined;
};

const itemAt = (doc: Mathpar, path: Path): Item | undefined => {
  let rule: Rule | undefined = doc.rules[path.rule];
  let item: Item | undefined;
  for (const step of path.steps) {
    item = rule?.[step.part].lines[step.line]?.items[step.item];
    rule = item?.kind === "rule" ? item.rule : undefined;
  }
  // A term of a stack stands as a formula of its own.
  const cell = path.steps.at(-1)?.cell;
  if (cell !== undefined && item?.kind === "math") {
    const term = item.stack?.[cell];
    return term === undefined ? undefined : { kind: "math", text: term.text, span: term.span };
  }
  return item;
};

/** The premise item a path names, the stack itself when the path ends in one of its terms. */
const stackItemAt = (doc: Mathpar, path: Path): MathItem | undefined => {
  const last = path.steps.at(-1);
  if (last === undefined) return undefined;
  const item = itemAt(doc, { rule: path.rule, steps: [...path.steps.slice(0, -1), { part: last.part, line: last.line, item: last.item }] });
  return item?.kind === "math" ? item : undefined;
};

/** A path as one string, to find a cell again after the rules are drawn anew. */
const pathKey = (path: Path): string =>
  `${path.rule}/${path.steps.map((x) => `${x.part[0]}${x.line}.${x.item}${x.cell === undefined ? "" : `.${x.cell}`}`).join("/")}`;

/** What a new cell holds until something is typed in it: drawn empty, kept in the source as □ so the file stays valid. */
const NEW_CELL = String.raw`\square`;

/** A formula's cell: its TeX in MathLive; a change is merged into the source text so untouched tokens keep their spacing. */
const mathField = (s: Session, item: Extract<Item, { kind: "math" }>, path: Path, role: "premise" | "conclusion"): MathfieldElement => {
  const fresh = item.text === NEW_CELL;
  const field = createRuleField(fresh ? "" : item.text, fieldMacros(), () => { focusIfAsked(s, field); });
  field.dataset["path"] = pathKey(path);
  field.dataset["role"] = role;
  if (fresh) field.classList.add("dev-rules-math--empty");
  let start = field.value;
  field.addEventListener("focusin", () => { start = field.value; });
  field.addEventListener("input", () => { field.classList.toggle("dev-rules-math--empty", field.value.trim() === ""); });
  field.addEventListener("change", () => {
    const value = field.value;
    const now = itemAt(s.doc, path);
    if (value === start || now?.kind !== "math") return;
    start = value;
    // An emptied cell keeps its place in the source as □ until it is removed.
    const text = value.trim() === "" ? NEW_CELL : mergeTexEdit(now.text === NEW_CELL ? "" : now.text, value);
    change(s, [setText(now.span, text)], false);
  });
  field.addEventListener("keydown", (e) => { onCellKey(s, field, path, role, e); }, { capture: true });
  walkOnMoveOut(s, field);
  return field;
};

/** The rule a cell belongs to, the path of that rule, and whether it is a top rule. */
const ownerOf = (path: Path): { readonly rulePath: Path; readonly top: boolean; readonly line: number } => ({
  rulePath: { rule: path.rule, steps: path.steps.slice(0, -1) },
  top: path.steps.length === 1,
  line: path.steps.at(-1)!.line,
});

/** Remove what an armed cell stands for: a premise, or (from the conclusion) its whole rule. */
const removeFor = (s: Session, path: Path, role: "premise" | "conclusion"): Splice | null => {
  const { rulePath, top, line } = ownerOf(path);
  if (role === "premise") {
    // A term of a stack: just that term (the stack unwraps when one is left).
    const cell = path.steps.at(-1)?.cell;
    const stack = cell === undefined ? undefined : stackItemAt(s.doc, path);
    if (cell !== undefined && stack?.stack !== undefined) return removeStackCell(stack, cell);
    const premises = ruleAt(s.doc, rulePath)?.premises;
    return premises === undefined ? null : removeLine(s.body, premises, line);
  }
  if (top) return s.doc.rules.length > 1 ? removeRule(s.doc, rulePath.rule) : null;
  // A nested rule is a premise line of the rule around it.
  const parentPath: Path = { rule: path.rule, steps: rulePath.steps.slice(0, -1) };
  const parent = ruleAt(s.doc, parentPath)?.premises;
  return parent === undefined ? null : removeLine(s.body, parent, rulePath.steps.at(-1)!.line);
};

/** The element the red overlay of an armed delete covers: the premise, or the rule the conclusion closes. */
const armTargetOf = (field: HTMLElement, role: "premise" | "conclusion"): HTMLElement =>
  role === "premise" ? field : (field.closest<HTMLElement>(".dev-rules-rule") ?? field);

/**
 * Keys in a cell, as Mathcha's cells take them: Backspace or Delete in an
 * empty cell arms the removal of what the cell stands for (a premise, or the
 * rule a conclusion closes), a second press removes it; Enter opens the
 * insertion compass around the cell; `/` in a premise nests a rule.
 */
/**
 * `/` in a premise: the premise becomes a nested rule, what was typed its
 * premise and a new empty conclusion under the bar taking the caret (where
 * MathLive's own `/` would start a fraction's denominator). A fraction in a
 * rule reads as an inference step, and a nested \inferrule is one: its own
 * cells, label, Tab order and drawing. \frac typed as a command stays a fraction.
 */
const nestRule = (s: Session, field: MathfieldElement, path: Path): void => {
  const item = itemAt(s.doc, path);
  if (item?.kind !== "math" || path.steps.at(-1)?.cell !== undefined) return;
  const typed = field.value.trim();
  const premise = typed === "" ? NEW_CELL : mergeTexEdit(item.text === NEW_CELL ? "" : item.text, field.value);
  s.focusAfter = pathKey({ rule: path.rule, steps: [...path.steps, { part: "conclusion", line: 0, item: 0 }] });
  change(s, [setText(item.span, String.raw`\inferrule{` + premise + "}{" + NEW_CELL + "}")]);
};

const onCellKey = (s: Session, field: MathfieldElement, path: Path, role: "premise" | "conclusion", e: KeyboardEvent): void => {
  if (e.key === "/" && role === "premise" && !e.ctrlKey && !e.metaKey && !e.altKey && path.steps.at(-1)?.cell === undefined) {
    e.preventDefault();
    e.stopPropagation();
    nestRule(s, field, path);
    return;
  }
  if (erasesEmpty(field, e)) {
    e.preventDefault();
    e.stopPropagation();
    armOrRemove(s, armTargetOf(field, role), () => removeFor(s, path, role));
    return;
  }
  if (s.armed !== null && !["Shift", "Control", "Alt", "Meta"].includes(e.key)) { s.armed.classList.remove("dev-rules-armed"); s.armed = null; }
  if (plainEnter(e)) {
    e.preventDefault();
    e.stopPropagation();
    openCompass(s, field, compassFor(s, path, role));
  }
};

// ---- the insertion compass (Mathcha's Enter in an array cell)

/** What Enter in a cell offers, by direction; the right chip (after) is the default. */
const compassFor = (s: Session, path: Path, role: "premise" | "conclusion" | "label"): Chip[] => {
  // A label's path is its rule's own: no cell, so no row.
  const { rulePath, top, line } = role === "label" ? { rulePath: path, top: path.steps.length === 0, line: 0 } : ownerOf(path);
  const rule = (): Rule | undefined => ruleAt(s.doc, rulePath);
  /** Insert with `make`; the new cell is premise item `landing` of the result, which takes the caret. */
  const insertPremise = (landing: number, make: (premises: Lines) => Splice): void => {
    const premises = rule()?.premises;
    if (premises === undefined) return;
    s.focusAfter = pathKey({ rule: rulePath.rule, steps: [...rulePath.steps, { part: "premises", line: landing, item: 0 }] });
    change(s, [make(premises)]);
  };
  const premiseAt = (at: number): void => { insertPremise(at, (p) => insertLine(s.body, p, at, NEW_CELL)); };
  const ruleAt_ = (index: number): void => {
    // A new rule starts in its (empty) premise: premise, then conclusion, then label, by Tab.
    s.focusAfter = pathKey({ rule: index + 1, steps: [{ part: "premises", line: 0, item: 0 }] });
    change(s, [insertRule(s.doc, index, null, NEW_CELL, NEW_CELL)]);
  };
  if (role === "premise") {
    // Rows are runs of items between empty ones: a row above goes before this
    // row's first item, a row below after its last.
    const lines = rule()?.premises.lines ?? [];
    let first = line;
    while (first > 0 && lines[first - 1]!.items.length > 0) first -= 1;
    let last = line;
    while (last + 1 < lines.length && lines[last + 1]!.items.length > 0) last += 1;
    // Above or below this premise itself (a stack over its own column), or a
    // new row centred over the whole premise list: the near and the far chip.
    const step = path.steps.at(-1)!;
    const cell = step.cell ?? 0;
    const stackTerm = (where: "above" | "below"): void => {
      const item = stackItemAt(s.doc, path);
      if (item === undefined) return;
      const landing = item.stack === undefined ? (where === "above" ? 0 : 1) : (where === "above" ? cell : cell + 1);
      s.focusAfter = pathKey({ rule: path.rule, steps: [...path.steps.slice(0, -1), { part: step.part, line: step.line, item: step.item, cell: landing }] });
      change(s, [stackNext(item, cell, NEW_CELL, where)]);
    };
    return [
      { direction: "left", label: "Premise before", run: () => { premiseAt(line); } },
      { direction: "right", label: "Premise after", run: () => { premiseAt(line + 1); } },
      { direction: "up", label: "Above", run: () => { stackTerm("above"); } },
      { direction: "down", label: "Below", run: () => { stackTerm("below"); } },
      // Row above: the new item is `first`, then the empty one, then the old row.
      { direction: "up", far: true, label: "Row above", run: () => { insertPremise(first, (p) => insertRowBefore(s.body, p, first, NEW_CELL)); } },
      // Row below: after `last` come the empty item and then the new one.
      { direction: "down", far: true, label: "Row below", run: () => { insertPremise(last + 2, (p) => insertRowAfter(s.body, p, last, NEW_CELL)); } },
    ];
  }
  const label: Chip = { direction: "down", label: "Label", run: () => {
    s.panel.querySelector<HTMLElement>(`[data-label-for="${pathKey(rulePath)}"]`)?.focus();
  } };
  const premise: Chip = { direction: "up", label: "Premise", run: () => { premiseAt(rule()?.premises.lines.filter((l) => l.items.length > 0).length ?? 0); } };
  if (!top) return role === "label" ? [premise] : [premise, label];
  return [
    premise,
    { direction: "left", label: "Rule before", run: () => { ruleAt_(rulePath.rule - 1); } },
    { direction: "right", label: "Rule after", run: () => { ruleAt_(rulePath.rule); } },
    ...(role === "label" ? [] : [label]),
  ];
};

const ruleMenu = (s: Session, top: number): readonly { readonly label: string; readonly run: (() => void) | null }[] => {
  const count = s.doc.rules.length;
  return [
    { label: "Move earlier", run: top === 0 ? null : () => { change(s, swapRules(s.doc, top, top - 1)); } },
    { label: "Move later", run: top === count - 1 ? null : () => { change(s, swapRules(s.doc, top, top + 1)); } },
    { label: "Add a rule after", run: () => {
      s.focusAfter = pathKey({ rule: top + 1, steps: [{ part: "premises", line: 0, item: 0 }] });
      change(s, [insertRule(s.doc, top, null, NEW_CELL, NEW_CELL)]);
    } },
    { label: "Delete rule", run: count === 1 ? null : () => { change(s, [removeRule(s.doc, top)]); } },
  ];
};

/**
 * A rule's premises or conclusion, as mathpar sets them: the items between
 * `\\` side by side, a new row at each empty item (`\\\\`), rows in source
 * order top to bottom.
 */
const drawLines = (s: Session, lines: Lines, kind: "premises" | "conclusion", path: Path): HTMLElement => {
  const box = document.createElement("div");
  box.className = `dev-rules-${kind}`;
  let row: HTMLElement | null = null;
  for (const [index, line] of lines.lines.entries()) {
    if (line.items.length === 0) { row = null; continue; }
    if (row === null) {
      row = document.createElement("div");
      row.className = "dev-rules-row";
      box.append(row);
    }
    for (const [i, item] of line.items.entries()) {
      const here: Path = { rule: path.rule, steps: [...path.steps, { part: kind, line: index, item: i }] };
      const role = kind === "premises" ? "premise" : "conclusion";
      if (item.kind === "rule") { row.append(drawRule(s, item.rule, null, here)); continue; }
      if (item.stack === undefined) { row.append(mathField(s, item, here, role)); continue; }
      // A stack: its terms over one another, the last on the row's baseline, as the LaTeX array sets them.
      const column = document.createElement("div");
      column.className = "dev-rules-stack";
      for (const [c, term] of item.stack.entries()) {
        const at: Path = { rule: path.rule, steps: [...path.steps, { part: kind, line: index, item: i, cell: c }] };
        column.append(mathField(s, { kind: "math", text: term.text, span: term.span }, at, role));
      }
      row.append(column);
    }
  }
  return box;
};

/*
 * The label as the drawing sets it, Libertinus small capitals, edited as TeX:
 * a text-mode field (typing writes text; math goes in as in MathLive), its
 * value read back as the label's source with $…$ around the math.
 */
const LABEL_FIELD_CSS = `.ML__text:not(.ML__tt) { font-family: "Libertinus Serif", serif; font-variant: small-caps; }`;

const labelCell = (s: Session, rule: Rule, path: Path): HTMLElement => {
  const field = textCell(rule.name?.text ?? "", "dev-rules-name", "Rule label", LABEL_FIELD_CSS, (next) => {
    const now = ruleAt(s.doc, path);
    if (now !== undefined && next !== (now.name?.text ?? "")) change(s, [setName(now, next === "" ? null : next)], false);
  }, (field, e) => {
    // Enter offers the same chips as in the conclusion, minus the label itself.
    if (!plainEnter(e)) return false;
    e.preventDefault();
    e.stopPropagation();
    openCompass(s, field, compassFor(s, path, "label"));
    return true;
  }, { texCommands: true });
  field.dataset["labelFor"] = pathKey(path);
  if (rule.name === null) field.classList.add("dev-rules-name--empty");
  return field;
};

/** Change the figure (\rulefig) and bring the frame and the toolbar in line, keeping the cells (and focus) as they are. */
const changeFigure = (s: Session, update: Partial<Figure>): void => {
  change(s, [setFigure(s.doc, { ...figureSettings(s.doc), ...update })], false);
  showFigure(s);
};

/** The figure's look on the drawn rules and its state on the toolbar, from the body. */
const showFigure = (s: Session): void => {
  const figure = figureSettings(s.doc);
  const box = s.panel.querySelector<HTMLElement>(".dev-rules-figure");
  if (box === null) return;
  box.classList.toggle("dev-rules-figure--framed", figure.frame);
  box.classList.toggle("dev-rules-figure--captioned", figure.caption !== "");
  box.classList.toggle("dev-rules-figure--formed", figure.form !== "");
  box.dataset["at"] = figure.at;
  box.dataset["formAt"] = figure.formAt;
  for (const b of s.panel.querySelectorAll<HTMLButtonElement>("[data-figure]")) {
    const [key, value] = (b.dataset["figure"] ?? "").split(":") as [keyof Figure, string];
    b.setAttribute("aria-pressed", String(String(figure[key]) === value));
  }
  // A position does something only when there is a caption or a form to place.
  for (const [key, text, what] of [["at", figure.caption, "caption"], ["formAt", figure.form, "form box"]] as const) {
    for (const b of s.panel.querySelectorAll<HTMLButtonElement>(`[data-figure^="${key}:"]`)) {
      b.disabled = text === "";
      b.title = text === "" ? `No ${what} to place: type one first` : b.getAttribute("aria-label") ?? "";
    }
  }
  s.snap?.update();
};

/** The rules inside their figure: the form box on top, the caption under them, both cells, framed or not. */
const drawFigure = (s: Session, rules: HTMLElement): HTMLElement => {
  const figure = figureSettings(s.doc);
  const box = document.createElement("div");
  box.className = "dev-rules-figure";
  const formRow = document.createElement("div");
  formRow.className = "dev-rules-form-row";
  const form = createRuleField(figure.form, fieldMacros());
  form.classList.add("dev-rules-form");
  if (figure.form === "") form.classList.add("dev-rules-math--empty");
  form.setAttribute("aria-label", "Judgment form (boxed in a top corner)");
  form.addEventListener("input", () => { form.classList.toggle("dev-rules-math--empty", form.value.trim() === ""); });
  form.addEventListener("change", () => {
    const next = mergeTexEdit(figureSettings(s.doc).form, form.value).trim();
    if (next !== figureSettings(s.doc).form) changeFigure(s, { form: next });
  });
  formRow.append(form);
  const captionRow = document.createElement("div");
  captionRow.className = "dev-rules-caption-row";
  const line = document.createElement("div");
  line.className = "dev-rules-capline";
  captionRow.append(line, textCell(figure.caption, "dev-rules-caption", "Caption", LABEL_FIELD_CSS, (next) => {
    if (next !== figureSettings(s.doc).caption) changeFigure(s, { caption: next });
  }, undefined, { texCommands: true }));
  box.append(formRow, rules, captionRow);
  return box;
};

/** One rule, as mathpar sets it; `top` is its index among the body's rules (null for a nested one). */
const drawRule = (s: Session, rule: Rule, top: number | null, path: Path): HTMLElement => {
  const card = document.createElement("div");
  card.className = "dev-rules-rule";
  const bar = document.createElement("div");
  bar.className = "dev-rules-bar";
  // In reading and Tab order: premises, conclusion, label; the grid puts the label right of the bar.
  card.append(drawLines(s, rule.premises, "premises", path), bar, drawLines(s, rule.conclusion, "conclusion", path), labelCell(s, rule, path));
  if (top !== null) menuOn(s, card, ".dev-rules-rule", () => ruleMenu(s, top));
  return card;
};

const draw = (s: Session): void => {
  const rules = document.createElement("div");
  rules.className = "dev-rules-list";
  for (const [i, rule] of s.doc.rules.entries()) { rules.append(drawRule(s, rule, i, { rule: i, steps: [] })); }
  const figure = drawFigure(s, rules);
  const bar = document.createElement("div");
  bar.className = "dev-rules-actions";
  // Premise alignment: mathpar centres them unless \mprset{flushleft}; one choice for the whole call.
  const options = prefixOptions(s.doc);
  const left = options === "flushleft";
  s.panel.classList.toggle("dev-rules--flushleft", left);
  const settable = options === null || options === "flushleft" || options === "center";
  const align = document.createElement("div");
  align.className = "dev-rules-align";
  align.setAttribute("role", "group");
  align.setAttribute("aria-label", "Premise alignment");
  for (const [icon, label, flush] of [["align-center", "Centred premises", false], ["align-left", "Premises flush left", true]] as const) {
    const b = button(icon, label, () => { if (left !== flush) change(s, [setPrefix(s.doc, flush ? "flushleft" : null)]); });
    b.setAttribute("aria-pressed", String(left === flush));
    b.disabled = !settable;
    if (!settable) b.title = String.raw`Set by \mprset{${options ?? ""}} in the source`;
    align.append(b);
  }
  // The figure (tex/infrules.sty): a frame, where the caption and the form box sit.
  const figureGroup = (label: string, choices: readonly (readonly [GlyphName, string, keyof Figure, string])[]): HTMLElement => {
    const group = document.createElement("div");
    group.className = "dev-rules-group";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    for (const [icon, name, key, value] of choices) {
      const b = button(icon, name, () => {
        const now = figureSettings(s.doc);
        const next = key === "frame" ? !now.frame : value;
        changeFigure(s, { [key]: next });
      });
      b.dataset["figure"] = `${key}:${value}`;
      group.append(b);
    }
    return group;
  };
  bar.append(
    align,
    figureGroup("Frame", [["square", "Frame around the rules", "frame", "true"]]),
    figureGroup("Caption position", [["align-left", "Caption at the left", "at", "left"], ["align-center", "Caption centred", "at", "center"], ["align-right", "Caption at the right", "at", "right"]]),
    figureGroup("Form box position", [["arrow-left-to-line", "Form box top left", "formAt", "left"], ["arrow-right-to-line", "Form box top right", "formAt", "right"]]),
    ...closeButtons(s),
  );
  s.panel.append(figure, bar);
  foldToolbar(s, bar);
  showFigure(s);
};

export const initInfruleEditor = (): void => {
  registerCellEditor<Mathpar>({
    split: bodyOf, render: draw, what: "These rules",
    parse: (body, raw) => {
      const parsed = parseMathpar(body);
      const unbalanced = parsed.ok && !raw ? unbalancedGroup(body) : null;
      return unbalanced === null ? parsed : { ok: false, reason: unbalanced };
    },
    snap: ".dev-rules-bar, .dev-rules-capline",
  });
  addStyles(String.raw`
/* Centred while it fits; a derivation wider than the column scrolls (safe). The padding keeps a focused cell's outline inside the scroll box, which clips. */
/* mathpar's spacing, one value for every rule (a nested \\inferrule is the same fraction as a top one): between rows of premises (\\mpr@rulelineskip), and from the bar to what it separates. */
.dev-rules { --rules-row-gap: 0.2em; --rules-bar-gap: 0.15em; }
.dev-rules-list { display: flex; flex-wrap: wrap; gap: 20px 32px; justify-content: safe center; align-items: flex-end; overflow-x: auto; padding: 4px; }
/* A rule as mathpar sets it, at the drawing's size (10pt math scaled 1.3 by dvisvgm: 13pt), so its em spacing is mathpar's. */
.dev-rules-rule { font-size: 13pt; display: grid; grid-template-columns: auto auto; column-gap: 0.3em; row-gap: 0; align-items: center; }
/* Premises: rows top to bottom, 0.2em apart (\mpr@rulelineskip); in a row, items 2em apart (\mpr@sep). Centred, or flush left with \mprset{flushleft}. */
.dev-rules-premises { grid-row: 1; }
.dev-rules-bar { grid-row: 2; }
.dev-rules-conclusion { grid-row: 3; }
.dev-rules-premises, .dev-rules-conclusion { grid-column: 1; display: flex; flex-direction: column; align-items: center; row-gap: var(--rules-row-gap); }
.dev-rules-row { display: flex; flex-wrap: wrap; justify-content: center; align-items: flex-end; column-gap: 2em; }
.dev-rules--flushleft .dev-rules-premises, .dev-rules--flushleft .dev-rules-conclusion { align-items: flex-start; }
.dev-rules--flushleft .dev-rules-row { justify-content: flex-start; }
/* The bar, close to what it separates as a TeX fraction is (pixel-snap.ts keeps it on whole device pixels). */
.dev-rules-bar { grid-column: 1; block-size: 1px; margin-block: var(--rules-bar-gap); background: var(--text-color, #1b1b21); }
/* A premise ends 0.1em under its ink (the field's own 0.3em would hold it 5px off the bar, the drawing has it 3px off); the bar's own margin keeps the field's tint clear of it. */
.dev-rules-premises :is(.dev-rules-row > math-field, .dev-rules-stack > math-field:last-child)::part(content) { padding-block-end: 0.1em; }
/* The label as the drawing has it: small capitals (its field's text style) at 0.9 of the math. */
/* Its negative block margins keep it from setting the bar row's height: the bar would be centred in a row as tall as the field, far from the premises and the conclusion. */
math-field.dev-rules-name { grid-column: 2; grid-row: 2; justify-self: start; font-size: 0.9em; margin-block: -1em; }
/* An empty label is out of sight until its rule is worked on, but stays focusable (visibility: hidden would drop it from the Tab walk). */
.dev-rules-rule:not(:focus-within, :hover) > .dev-rules-name--empty { opacity: 0; }
/*
 * The figure, as tex/infrules.sty sets it: a hairline frame 2mm in from the
 * sides, 2.5mm from the top and 1.5mm from the bottom (at the drawing's 1.3
 * scale), the form box in a top corner, the caption in small capitals at
 * footnote size under a hairline. An empty caption or form cell shows only
 * while the editor is pointed at or worked in, and stays a Tab stop.
 */
.dev-rules-figure { display: flex; flex-direction: column; gap: 4px; font-size: 13pt; }
.dev-rules-figure > .dev-rules-list { font-size: initial; }
.dev-rules-figure--framed { border: 1px solid var(--text-color, #1b1b21); padding: 0.73em 0.58em 0.44em; }
.dev-rules-form-row, .dev-rules-caption-row { display: flex; flex-direction: column; align-items: center; gap: 0.2em; }
.dev-rules-form-row { align-items: flex-end; }
.dev-rules-figure[data-form-at="left"] > .dev-rules-form-row { align-items: flex-start; }
.dev-rules-figure[data-at="left"] > .dev-rules-caption-row { align-items: flex-start; }
.dev-rules-figure[data-at="right"] > .dev-rules-caption-row { align-items: flex-end; }
/* \fbox around the form: a hairline 3pt out from it. */
.dev-rules-figure--formed math-field.dev-rules-form { box-shadow: 0 0 0 1px var(--text-color, #1b1b21); padding-inline: 0.25em; }
math-field.dev-rules-caption { font-size: 0.8em; }
.dev-rules-capline { display: none; align-self: stretch; block-size: 1px; background: var(--text-color, #1b1b21); }
.dev-rules-figure--framed.dev-rules-figure--captioned .dev-rules-capline { display: block; }
.dev-rules:not(:focus-within, :hover) :is(math-field.dev-rules-form, math-field.dev-rules-caption).dev-rules-math--empty { opacity: 0; }
/* A stack: terms over one another in one column, its last term on the row's baseline. */
.dev-rules-stack { display: flex; flex-direction: column; align-items: center; row-gap: 0.15em; }
`);
};
