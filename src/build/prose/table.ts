/**
 * Row and column rewrites of a forester table (\table{\tr{\td{…} \td{…}} …}),
 * from a row or a cell: add a row above or below (with as many empty cells as
 * the row it is added beside), delete a row or move it up or down, add a column left or right of a cell, delete a
 * cell's column, move it left or right. A column is not a node of the tree:
 * its rewrites touch the cell at one index in every row. Like typing.ts, each
 * is byte splices on the original source that keep every byte they do not
 * move; a row too short to have the column is left as it is.
 */

import { findNode, parentOf, type AstNode } from "./ast";
import { applySplices, insert, move, remove, type Splice } from "./editor";
import type { Schema } from "./schema";
import type { TypingResult } from "./typing";

export type TableOp = "row-before" | "row-after" | "row-delete" | "row-up" | "row-down" | "col-before" | "col-after" | "col-delete" | "col-left" | "col-right";
export const TABLE_OPS: readonly TableOp[] = ["row-before", "row-after", "row-delete", "row-up", "row-down", "col-before", "col-after", "col-delete", "col-left", "col-right"];

const CELLS: ReadonlySet<string> = new Set(["td", "th"]);

const refuse = (reason: string): TypingResult => ({ result: { ok: false, reason }, focus: null });
const done = (source: string, splices: readonly Splice[], focus: string | null): TypingResult =>
  ({ result: { ok: true, splices, source: applySplices(source, splices) }, focus });

const cellsOf = (row: AstNode): AstNode[] => row.children.filter((c) => CELLS.has(c.kind));
const rowsOf = (table: AstNode): AstNode[] => table.children.filter((c) => c.kind === "tr");

type Located = { readonly ok: true; readonly table: AstNode; readonly row: AstNode; readonly index: number | null } | { readonly ok: false; readonly reason: string };

/** The table, row and (when `id` names a cell) the cell's index, or why `id` is neither. */
const locate = (root: AstNode, id: string): Located => {
  const node = findNode(root, id);
  if (node === null) return { ok: false, reason: `no node ${id}` };
  const row = node.kind === "tr" ? node : (CELLS.has(node.kind) ? parentOf(root, id) : null);
  if (row?.kind !== "tr") return { ok: false, reason: "only a table's row or cell can be changed this way" };
  const table = parentOf(root, row.id);
  if (table?.kind !== "table") return { ok: false, reason: "this row is not in a table" };
  return { ok: true, table, row, index: node.kind === "tr" ? null : cellsOf(row).indexOf(node) };
};

/** A new row of `count` empty cells, beside `row`. */
const addRow = (schema: Schema, root: AstNode, source: string, table: AstNode, row: AstNode, side: "before" | "after"): TypingResult => {
  const count = Math.max(1, cellsOf(row).length);
  const text = String.raw`\tr{${Array.from({ length: count }, () => String.raw`\td{}`).join(" ")}}`;
  const index = table.children.indexOf(row) + (side === "after" ? 1 : 0);
  const result = insert(schema, root, source, table.id, index, "tr", text);
  return { result, focus: result.ok ? `${table.id}.${index}.0` : null };
};

/** `row` deleted (refused for a table's only row), or swapped with the row above or below; the cell at `index` stays in focus after a move. */
const rowEdit = (schema: Schema, root: AstNode, source: string, table: AstNode, row: AstNode, index: number | null, op: "row-delete" | "row-up" | "row-down"): TypingResult => {
  const rows = rowsOf(table);
  const at = rows.indexOf(row);
  if (op === "row-delete") {
    if (rows.length === 1) return refuse("the table's only row cannot be deleted; delete the table instead");
    return { result: remove(schema, root, source, row.id), focus: null };
  }
  const other = rows[op === "row-up" ? at - 1 : at + 1];
  if (other === undefined) return refuse(op === "row-up" ? "this is the first row" : "this is the last row");
  // Child indices of the table: above the other row, or just past it.
  const to = table.children.indexOf(other) + (op === "row-up" ? 0 : 1);
  const result = move(schema, root, source, row.id, table.id, to);
  if (!result.ok) return { result, focus: null };
  // Swapped with its neighbour, the row now sits where that neighbour was.
  const landed = table.children.indexOf(other);
  const cell = index === null ? null : row.children.indexOf(cellsOf(row)[index]!);
  return { result, focus: cell === null ? `${table.id}.${landed}` : `${table.id}.${landed}.${cell}` };
};

/** A new empty cell left or right of column `k` in every row that has it (a header cell in a header column), appended to rows too short. */
const addColumn = (source: string, table: AstNode, anchor: AstNode, k: number, side: "before" | "after"): TypingResult => {
  const splices: Splice[] = [];
  for (const row of rowsOf(table)) {
    const cells = cellsOf(row);
    const at = cells[k];
    const kind = at?.kind === "th" ? "th" : "td";
    const cell = `\\${kind}{}`;
    if (at === undefined) {
      const last = cells.at(-1);
      const end = last?.range.end ?? row.body?.start;
      if (end === undefined) continue;
      splices.push({ start: end, end, text: last === undefined ? cell : ` ${cell}` });
      continue;
    }
    if (side === "before") splices.push({ start: at.range.start, end: at.range.start, text: `${cell} ` });
    else splices.push({ start: at.range.end, end: at.range.end, text: ` ${cell}` });
  }
  // The new cell in the anchor row: where cell k was, or just after it.
  const atAnchor = cellsOf(anchor)[k];
  const child = atAnchor === undefined ? anchor.children.length : anchor.children.indexOf(atAnchor) + (side === "after" ? 1 : 0);
  return done(source, splices, `${anchor.id}.${child}`);
};

/** Column `k` taken out of every row that has it, with the space that separated it; refused if a row would be left empty. */
const deleteColumn = (source: string, table: AstNode, k: number): TypingResult => {
  const rows = rowsOf(table);
  // A row whose only cell is this column would be left empty.
  if (rows.some((row) => cellsOf(row).length === 1 && k === 0)) return refuse("the table's only column cannot be deleted; delete the table instead");
  const splices: Splice[] = [];
  for (const row of rows) {
    const cells = cellsOf(row);
    const at = cells[k];
    if (at === undefined) continue;
    const prev = cells[k - 1];
    const next = cells[k + 1];
    // The separator goes with the cell: the one before it, or for the first cell the one after it.
    const [start, end] = prev === undefined ? [at.range.start, next?.range.start ?? at.range.end] : [prev.range.end, at.range.end];
    splices.push({ start, end, text: "" });
  }
  return done(source, splices, null);
};

/** Column `k` swapped with its neighbour on `side` in every row that has both. */
const moveColumn = (source: string, table: AstNode, anchor: AstNode, k: number, by: -1 | 1): TypingResult => {
  const j = k + by;
  if (j < 0 || j >= cellsOf(anchor).length) return refuse(by < 0 ? "this is the first column" : "this is the last column");
  const splices: Splice[] = [];
  for (const row of rowsOf(table)) {
    const cells = cellsOf(row);
    const a = cells[Math.min(k, j)];
    const b = cells[Math.max(k, j)];
    if (a === undefined || b === undefined) continue;
    const textA = source.slice(a.range.start, a.range.end);
    const textB = source.slice(b.range.start, b.range.end);
    splices.push({ start: a.range.start, end: a.range.end, text: textB }, { start: b.range.start, end: b.range.end, text: textA });
  }
  const moved = cellsOf(anchor)[j]!;
  return done(source, splices, moved.id);
};

export const tableRewrite = (schema: Schema, root: AstNode, source: string, id: string, op: TableOp): TypingResult => {
  const found = locate(root, id);
  if (!found.ok) return refuse(found.reason);
  const { table, row, index } = found;
  if (op === "row-before" || op === "row-after") return addRow(schema, root, source, table, row, op === "row-before" ? "before" : "after");
  if (op === "row-delete" || op === "row-up" || op === "row-down") return rowEdit(schema, root, source, table, row, index, op);
  if (index === null || index < 0) return refuse("a column is changed from one of its cells");
  switch (op) {
    case "col-before": { return addColumn(source, table, row, index, "before"); }
    case "col-after": { return addColumn(source, table, row, index, "after"); }
    case "col-delete": { return deleteColumn(source, table, index); }
    case "col-left": { return moveColumn(source, table, row, index, -1); }
    case "col-right": { return moveColumn(source, table, row, index, 1); }
  }
};
