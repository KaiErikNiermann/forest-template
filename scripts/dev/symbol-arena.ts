/*
 * The symbol arena page (/__dev/symbol-arena/): each snippet drawn three ways
 * side by side, so differences between the published rendering and the rule
 * editor can be found and fixed symbol by symbol.
 *
 *   LaTeX   the SVG forester's figure pipeline makes (scripts/symbol-arena/latex.ts)
 *   KaTeX   the build's own renderer and settings (scripts/symbol-arena/katex.ts)
 *   Editor  a MathLive field exactly as the rule editor builds one
 *
 * The data is data.json, written by `just symbol-arena`, with each row's
 * measured differences. Every column draws at the same reference size.
 */
import { MathfieldElement } from "mathlive";
import { sortedEntries, describe, type SortMode } from "../symbol-arena/order";
import type { ArenaData, Column, Entry } from "../symbol-arena/types";
import { loadMacros } from "./source-edit/math";
import { addRuleFieldStyles, createRuleField } from "./source-edit/rule-field";

const BASE = "/__dev/symbol-arena";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const ink = (column: "latex" | Column): HTMLElement => {
  const box = el("div", "ink");
  box.dataset["column"] = column;
  return box;
};

const latexCell = (entry: Entry): HTMLElement => {
  const box = ink("latex");
  if (entry.svg === null) box.append(el("span", "failure", "did not compile"));
  else {
    const img = el("img");
    img.src = `${BASE}/svg/${entry.svg}`;
    img.alt = entry.tex;
    box.append(img);
  }
  return box;
};

const katexCell = (entry: Entry): HTMLElement => {
  const box = ink("katex");
  if (entry.katex === null) box.append(el("span", "failure", "KaTeX error"));
  else box.insertAdjacentHTML("beforeend", entry.katex);
  return box;
};

/** A rule's field, built as infrule.ts builds one (mathField): macros, value, then the page's math fonts and the rule text face. */
const editorCell = (entry: Entry, macros: Readonly<Record<string, unknown>>, fields: MathfieldElement[]): HTMLElement => {
  const box = ink("editor");
  const field = createRuleField(entry.tex, macros);
  box.append(field);
  fields.push(field);
  return box;
};

const differenceCell = (entry: Entry): HTMLElement => {
  const cell = el("div", "differences");
  for (const [column, label, error] of [["katex", "KaTeX", entry.katexError], ["editor", "Editor", null]] as const) {
    const difference = entry.differences[column];
    const line = el("div", "difference");
    line.append(el("span", "difference-column", label));
    const text = error === null ? (difference === undefined ? "not measured" : describe(difference)) : "does not render";
    line.append(el("span", error === null ? "difference-value" : "difference-value failure", text));
    if (error !== null) line.title = error;
    cell.append(line);
  }
  return cell;
};

const sourceCell = (entry: Entry): HTMLElement => {
  const cell = el("div", "source");
  cell.append(el("code", "source-tex", entry.tex));
  cell.append(el("span", "source-note", entry.note ?? entry.id));
  return cell;
};

const row = (entry: Entry, macros: Readonly<Record<string, unknown>>, fields: MathfieldElement[]): HTMLElement => {
  const tr = el("div", "row");
  tr.setAttribute("role", "row");
  tr.dataset["id"] = entry.id;
  const cells: HTMLElement[] = [sourceCell(entry), latexCell(entry), katexCell(entry), editorCell(entry, macros, fields), differenceCell(entry)];
  for (const cell of cells) cell.setAttribute("role", "cell");
  tr.append(...cells);
  return tr;
};

const SORTS: readonly { mode: SortMode; label: string }[] = [
  { mode: "editor", label: "Editor" },
  { mode: "katex", label: "KaTeX" },
  { mode: "worst", label: "Worst" },
];

const toolbar = (onSort: (mode: SortMode) => void, onFilter: (text: string) => void, count: HTMLElement): HTMLElement => {
  const bar = el("div", "toolbar");
  const group = el("div", "segments");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Sort by difference");
  for (const { mode, label } of SORTS) {
    const button = el("button", "segment", label);
    button.type = "button";
    button.dataset["mode"] = mode;
    button.setAttribute("aria-pressed", String(mode === "editor"));
    button.addEventListener("click", () => {
      for (const other of group.querySelectorAll("button")) other.setAttribute("aria-pressed", String(other === button));
      onSort(mode);
    });
    group.append(button);
  }
  const filter = el("input", "filter");
  filter.type = "search";
  filter.placeholder = "Filter";
  filter.setAttribute("aria-label", "Filter snippets");
  filter.addEventListener("input", () => { onFilter(filter.value); });
  bar.append(group, filter, count);
  return bar;
};

const loadData = async (): Promise<ArenaData> => {
  const response = await fetch(`${BASE}/data.json`);
  if (!response.ok) throw new Error(`data.json: HTTP ${response.status}; run \`just symbol-arena\` first`);
  return (await response.json()) as ArenaData;
};

/** True once every field has drawn its formula. */
const fieldsDrawn = (fields: readonly MathfieldElement[]): boolean =>
  fields.every((f) => (f.shadowRoot?.querySelector(".ML__base") ?? null) !== null);

const waitDrawn = async (fields: readonly MathfieldElement[]): Promise<void> => {
  await document.fonts.ready;
  const until = performance.now() + 15_000;
  while (!fieldsDrawn(fields) && performance.now() < until) await new Promise((resolve) => { requestAnimationFrame(resolve); });
  await new Promise((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(resolve); }); });
};

const main = async (): Promise<void> => {
  const root = document.querySelector<HTMLElement>("#arena");
  if (root === null) return;
  addRuleFieldStyles();
  try {
    const [data, macros] = await Promise.all([loadData(), loadMacros()]);
    document.documentElement.style.setProperty("--arena-font-size", `${data.fontSizePx}px`);
    const body = el("div", "rows");
    body.setAttribute("role", "rowgroup");
    const count = el("span", "count");
    const state = { mode: "editor" as SortMode, text: "" };
    const fields: MathfieldElement[] = [];
    const draw = (): void => {
      const shown = sortedEntries(data.entries, state.mode).filter((e) => `${e.id} ${e.tex} ${e.note ?? ""}`.toLowerCase().includes(state.text.toLowerCase()));
      fields.length = 0;
      body.replaceChildren(...shown.map((entry) => row(entry, macros, fields)));
      count.textContent = `${shown.length} of ${data.entries.length}`;
      document.documentElement.dataset["ready"] = "false";
      void waitDrawn(fields).then(() => { document.documentElement.dataset["ready"] = "true"; });
    };
    const head = el("div", "row row-head");
    head.setAttribute("role", "row");
    for (const name of ["Source", "LaTeX", "KaTeX", "Editor", "Differences"]) {
      const cell = el("div", "head", name);
      cell.setAttribute("role", "columnheader");
      head.append(cell);
    }
    root.setAttribute("role", "table");
    root.append(toolbar((mode) => { state.mode = mode; draw(); }, (text) => { state.text = text; draw(); }, count), head, body);
    draw();
  } catch (error) {
    root.append(el("p", "failure", error instanceof Error ? error.message : String(error)));
    document.documentElement.dataset["ready"] = "error";
  }
};

void main();
