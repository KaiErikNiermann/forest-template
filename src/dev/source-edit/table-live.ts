/**
 * A table's row and column rewrites (src/build/prose/table.ts) followed on
 * the page itself, so the page stays editable until the rebuild (TASK-1.33.4):
 * the rows and cells are added, removed or reordered in the DOM the way the
 * write changed the file, and respan.ts gives them their spans.
 */

import type { TableOp } from "../../build/prose/table";
import type { ViewFile, ViewNode } from "../../build/prose/view";
import { formatSourceSpan } from "../../build/source-span";
import { markMade } from "./respan";
import { spanOf } from "./core";
import { findById } from "./views";

const make = (tag: "tr" | "td" | "th"): HTMLElement => {
  const el = document.createElement(tag);
  markMade(el);
  return el;
};

/** A new row of `count` empty cells, as the server writes it. */
const newRow = (count: number): HTMLElement => {
  const row = make("tr");
  row.append(...Array.from({ length: Math.max(1, count) }, () => make("td")));
  return row;
};

/** The cell of kind `kind` a new column puts beside `at`: a header cell in a header column. */
const newCell = (at: HTMLTableCellElement | undefined): HTMLElement => make(at?.tagName === "TH" ? "th" : "td");

const addColumn = (rows: readonly HTMLTableRowElement[], k: number, side: "before" | "after"): void => {
  for (const row of rows) {
    const at = row.cells[k];
    const cell = newCell(at);
    if (at === undefined) {
      // A row too short to have the column gets the cell at its end.
      row.append(cell);
    } else if (side === "before") {
      at.before(cell);
    } else {
      at.after(cell);
    }
  }
};

const moveColumn = (rows: readonly HTMLTableRowElement[], k: number, by: -1 | 1): void => {
  for (const row of rows) {
    const [a, b] = [row.cells[k], row.cells[k + by]];
    if (a === undefined || b === undefined) continue;
    if (by < 0) {
      b.before(a);
    } else {
      b.after(a);
    }
  }
};

/** The id of the table a row or cell (`kind`, `id`) is in. */
export const tableIdOf = (kind: string, id: string): string => id.split(".").slice(0, kind === "tr" ? -1 : -2).join(".");

/**
 * Change the table around `at` (a row or one of its cells) as `op` changed the
 * file. False, with the page untouched, when the page's table does not have the
 * shape the op assumes.
 */
export const applyTableOp = (at: HTMLElement, op: TableOp): boolean => {
  const row = at.closest("tr");
  const table = row?.closest("table") ?? null;
  if (row === null || table === null) return false;
  const rows = [...table.rows];
  const k = at.matches("td, th") ? [...row.cells].indexOf(at as HTMLTableCellElement) : -1;
  const isColumnOp = op.startsWith("col-");
  if (isColumnOp && k < 0) return false;
  switch (op) {
    case "row-before": { row.before(newRow(row.cells.length)); return true; }
    case "row-after": { row.after(newRow(row.cells.length)); return true; }
    case "row-delete": { row.remove(); return true; }
    case "row-up": {
      const other = rows[rows.indexOf(row) - 1];
      if (other === undefined) return false;
      other.before(row);
      return true;
    }
    case "row-down": {
      const other = rows[rows.indexOf(row) + 1];
      if (other === undefined) return false;
      other.after(row);
      return true;
    }
    case "col-before": { addColumn(rows, k, "before"); return true; }
    case "col-after": { addColumn(rows, k, "after"); return true; }
    case "col-delete": {
      for (const r of rows) r.cells[k]?.remove();
      return true;
    }
    case "col-left": { moveColumn(rows, k, -1); return true; }
    case "col-right": { moveColumn(rows, k, 1); return true; }
  }
};

/**
 * Give the table's rows that lack a span theirs in `view`: a column rewrite
 * replaces the bytes from the first row's cell to the last row's, so those two
 * rows reach into the edit without lying inside it and the shift drops their
 * spans. `tableId` names the table in `view`. False when the rows and the
 * table's rows in the view do not pair.
 */
export const respanRows = (table: HTMLTableElement, tableId: string, view: ViewFile, file: string): boolean => {
  const tableNode = findById(view, tableId);
  if (tableNode?.kind !== "table") return false;
  const nodes: readonly ViewNode[] = tableNode.children.filter((c) => c.kind === "tr");
  const rows = [...table.rows];
  if (rows.length !== nodes.length) return false;
  for (const [i, row] of rows.entries()) {
    const node = nodes[i]!;
    if (spanOf(row) === null) row.dataset["src"] = formatSourceSpan({ file, start: node.bytes.start, end: node.bytes.end });
  }
  return true;
};
