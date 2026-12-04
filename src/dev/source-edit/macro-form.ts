/*
 * A macro's arguments as a form (TASK-1.24): one field per parameter of its
 * `%! sig`, for inserting the macro from the block palette and for editing
 * the arguments of a call already in a tree (insert.ts).
 *
 * Each field fits its parameter's kind: a choice for an enum, a number field,
 * a text area for content (monospace for opaque text), and for a dynamic value
 * a field that completes from the language server: the forest's trees for
 * `@tree-id`, and for any other source (`@language`, `@taxon`, …) what the
 * server offers for that argument of the call. A flag string is one field
 * with its fields named under it. Every value is checked as it is typed by the
 * same check the dev server applies before writing (src/build/prose/macro-args.ts
 * argProblem), and the server's own refusal, if any, is shown in the form,
 * which stays open with what was typed.
 *
 * Enter in a one-line field, or Ctrl+Enter anywhere, submits; Escape closes.
 */

import type { Param } from "@forester/core";
import { argProblem } from "../../build/prose/macro-args";
import { placeInView } from "./cell-editor";
import { completionsAt, datalistOf, treeEntries } from "./completions";
import { addStyles, registerBusy } from "./core";

export interface MacroFormRequest {
  readonly file: string;
  readonly name: string;
  readonly params: readonly Param[];
  /** What each field holds to begin with: the call's arguments, or nothing for a new one. */
  readonly values?: readonly string[];
  /** The element the form opens under. */
  readonly anchor: HTMLElement;
  /** A byte offset of the file outside any group, where the language server is asked about a call of the macro. */
  readonly offset: number;
  /** The submit button's label: "Insert" or "Save". */
  readonly action: string;
  /** Write the values; the reason when they were refused (the form stays open), null when written (it closes). */
  readonly submit: (values: readonly string[]) => Promise<string | null>;
}

interface Field {
  readonly param: Param;
  readonly control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  readonly problem: HTMLElement;
}

let open: { readonly el: HTMLElement; readonly back: Element | null } | null = null;
let writing = false;

export const closeMacroForm = (restoreFocus = false): void => {
  if (open === null) return;
  const { el, back } = open;
  open = null;
  el.remove();
  if (restoreFocus && back instanceof HTMLElement) back.focus();
};

/** The kind of a parameter as the form says it: "note | warn", "a number", "a tree", "flags: mode, width". */
const kindHint = (param: Param): string => {
  const kind = param.kind;
  switch (kind.tag) {
    case "content": { return "text";
    }
    case "opaque": { return "verbatim text";
    }
    case "enum": { return kind.values.join(" | ");
    }
    case "number": { return "a number";
    }
    case "dynamic": { return kind.source === "tree-id" ? "a tree" : kind.source;
    }
    case "flags": { return kind.fields.map((f, i) => (i === 0 ? f.name : `${f.name}=`) + (f.optional ? "?" : "")).join(" ");
    }
  }
};

/** The control for `param`, holding `value`. */
const controlFor = (request: MacroFormRequest, param: Param, index: number, value: string): Field["control"] => {
  const kind = param.kind;
  if (kind.tag === "enum") {
    const select = document.createElement("select");
    const choices = [...(param.optional || !kind.values.includes(value) ? [""] : []), ...kind.values];
    for (const choice of choices) select.add(new Option(choice === "" ? "—" : choice, choice));
    select.value = value;
    return select;
  }
  if (kind.tag === "content" || kind.tag === "opaque") {
    const area = document.createElement("textarea");
    area.rows = 2;
    area.value = value;
    area.spellcheck = kind.tag === "content";
    if (kind.tag === "opaque") area.classList.add("dev-macro-form-mono");
    return area;
  }
  const input = document.createElement("input");
  input.type = "text";
  input.value = value;
  input.autocomplete = "off";
  input.spellcheck = false;
  if (kind.tag === "number") input.inputMode = "decimal";
  if (kind.tag === "flags") input.classList.add("dev-macro-form-mono");
  if (kind.tag === "dynamic") void completeFrom(request, input, kind.source, index);
  return input;
};

/** Fill `input`'s completions: the trees for a tree id, else what the server offers for argument `index` of a call. */
const completeFrom = async (request: MacroFormRequest, input: HTMLInputElement, source: string, index: number): Promise<void> => {
  const entries = source === "tree-id"
    ? await treeEntries(request.file)
    : await completionsAt(request.file, request.offset, `\n\\${request.name}${"{}".repeat(index)}{`);
  if (!input.isConnected) return;
  const list = datalistOf(entries);
  input.after(list);
  input.setAttribute("list", list.id);
};

/** Show `field`'s problem with its value, if any; true when it has one. */
const check = (field: Field): boolean => {
  const problem = argProblem(field.param, field.control.value);
  // The check names the parameter; beside its own field the name is already said.
  field.problem.textContent = problem?.replace(`${field.param.name}: `, "") ?? "";
  field.problem.hidden = problem === null;
  field.control.setAttribute("aria-invalid", String(problem !== null));
  return problem !== null;
};

const fieldRow = (request: MacroFormRequest, param: Param, index: number): { readonly field: Field; readonly els: readonly HTMLElement[] } => {
  const id = `dev-macro-form-${index}`;
  const label = document.createElement("label");
  label.className = "dev-macro-form-label";
  label.htmlFor = id;
  label.textContent = param.name;
  if (param.optional) {
    const optional = document.createElement("span");
    optional.className = "dev-macro-form-optional";
    optional.textContent = "optional";
    label.append(optional);
  }
  const cell = document.createElement("div");
  cell.className = "dev-macro-form-cell";
  const control = controlFor(request, param, index, request.values?.[index] ?? "");
  control.id = id;
  control.className = [control.className, "dev-macro-form-control"].join(" ").trim();
  const hint = document.createElement("span");
  hint.className = "dev-macro-form-hint";
  hint.textContent = kindHint(param);
  const problem = document.createElement("span");
  problem.className = "dev-macro-form-problem";
  problem.hidden = true;
  cell.append(control, hint, problem);
  return { field: { param, control, problem }, els: [label, cell] };
};

const button = (label: string, primary: boolean): HTMLButtonElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = primary ? "dev-macro-form-primary" : "";
  const text = document.createElement("span");
  text.textContent = label;
  b.append(text);
  return b;
};

/** Open the form for `request` under its anchor, its first field focused. */
export const openMacroForm = (request: MacroFormRequest): void => {
  closeMacroForm();
  const el = document.createElement("form");
  el.className = "dev-macro-form";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", `Arguments of \\${request.name}`);
  const title = document.createElement("div");
  title.className = "dev-macro-form-title";
  title.textContent = `\\${request.name}`;
  const grid = document.createElement("div");
  grid.className = "dev-macro-form-grid";
  const rows = request.params.map((p, i) => fieldRow(request, p, i));
  for (const row of rows) grid.append(...row.els);
  const fields = rows.map((r) => r.field);
  const refusal = document.createElement("div");
  refusal.className = "dev-macro-form-refusal";
  refusal.setAttribute("role", "alert");
  refusal.hidden = true;
  const cancel = button("Cancel", false);
  const submit = button(request.action, true);
  submit.type = "submit";
  const actions = document.createElement("div");
  actions.className = "dev-macro-form-actions";
  actions.append(cancel, submit);
  el.append(title, grid, refusal, actions);
  document.body.append(el);
  open = { el, back: document.activeElement };

  for (const field of fields) field.control.addEventListener("input", () => { check(field); });
  cancel.addEventListener("click", () => { closeMacroForm(true); });
  el.addEventListener("submit", (event) => {
    event.preventDefault();
    const bad = fields.filter(check);
    if (bad.length > 0) { bad[0]?.control.focus(); return; }
    if (writing) return;
    writing = true;
    submit.disabled = true;
    void request.submit(fields.map((f) => f.control.value)).then((reason) => {
      if (reason === null) { closeMacroForm(); return; }
      refusal.textContent = reason;
      refusal.hidden = false;
    }).finally(() => { writing = false; submit.disabled = false; });
  });
  el.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMacroForm(true); return; }
    // Enter in a text area is a new line; Ctrl+Enter submits from anywhere.
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); el.requestSubmit(); }
  });
  const at = request.anchor.getBoundingClientRect();
  placeInView(el, at.left, at.bottom + 6, at.top);
  fields[0]?.control.focus();
};

export const initMacroForm = (): void => {
  addStyles(`
.dev-macro-form {
  position: absolute; z-index: 1000; inline-size: min(26rem, calc(100vw - 16px));
  display: flex; flex-direction: column; gap: 8px; padding: 8px 10px;
  font: 0.8125rem/1.4 system-ui, sans-serif; color: var(--text-color, #1b1b21);
  background: var(--bg-color, #fff); border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  border-radius: var(--radius-md, 6px); box-shadow: 0 6px 20px color-mix(in srgb, #000 18%, transparent);
}
.dev-macro-form-title { font: 600 0.8125rem/1.25 var(--font-mono, ui-monospace, monospace); }
/* --_control: a field's height; each label's first line is centred on its field's first line. */
.dev-macro-form { --_control: 28px; }
@media (pointer: coarse) { .dev-macro-form { --_control: 44px; } }
.dev-macro-form-grid { display: grid; grid-template-columns: fit-content(8rem) minmax(0, 1fr); gap: 6px 10px; align-items: start; }
.dev-macro-form-label { display: flex; flex-direction: column; padding-block-start: calc((var(--_control) - 1lh) / 2); font-weight: 500; overflow-wrap: anywhere; }
.dev-macro-form-optional { font-size: 0.75rem; font-weight: 400; color: var(--muted-color, #6b6b76); }
.dev-macro-form-cell { display: flex; flex-direction: column; gap: 2px; min-inline-size: 0; }
/* The padding centres a field's first line in its height, where the label's first line is: a text area's too. */
.dev-macro-form-control {
  box-sizing: border-box; min-block-size: var(--_control); padding-block: calc((var(--_control) - 1lh) / 2); padding-inline: 6px;
  font: inherit; color: inherit;
  background: color-mix(in srgb, var(--link-color, #174d8b) 6%, transparent); border: 0; border-radius: 4px; outline: none;
}
textarea.dev-macro-form-control { resize: vertical; }
.dev-macro-form-control:focus { background: color-mix(in srgb, var(--link-color, #174d8b) 16%, transparent); }
.dev-macro-form-control[aria-invalid="true"] { background: color-mix(in srgb, var(--error-ink, #b3261e) 10%, transparent); }
.dev-macro-form-mono { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.75rem; }
.dev-macro-form-hint { font-size: 0.75rem; color: var(--muted-color, #6b6b76); }
.dev-macro-form-problem, .dev-macro-form-refusal { font-size: 0.75rem; color: var(--error-ink, #b3261e); }
.dev-macro-form-problem[hidden], .dev-macro-form-refusal[hidden] { display: none; }
.dev-macro-form-actions { display: flex; justify-content: flex-end; gap: 6px; }
.dev-macro-form-actions button {
  min-block-size: 28px; padding: 6px 12px; font: 500 0.8125rem/1 system-ui, sans-serif; color: inherit;
  background: color-mix(in srgb, currentColor 8%, transparent); border: 0; border-radius: 4px; cursor: pointer;
}
.dev-macro-form-actions button.dev-macro-form-primary { color: var(--bg-color, #fff); background: var(--link-color, #174d8b); }
.dev-macro-form-actions button:disabled { opacity: 0.6; cursor: progress; }
.dev-macro-form-actions button > span { display: block; }
@supports (text-box: trim-both cap alphabetic) {
  .dev-macro-form-actions button > span, .dev-macro-form-title { text-box: trim-both cap alphabetic; }
}
@media (pointer: coarse) { .dev-macro-form-actions button { min-block-size: 44px; } }
`);
  // A press outside the form closes it, keeping nothing.
  document.addEventListener("pointerdown", (event) => {
    if (open !== null && !open.el.contains(event.target as Node)) closeMacroForm();
  }, true);
  registerBusy(() => open !== null || writing);
};
