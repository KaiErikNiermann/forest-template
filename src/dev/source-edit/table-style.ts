/**
 * A table's saved style across a row or column edit (TASK-19). A table's style
 * is keyed by an id the renderer hashes from its header cells and shape
 * (src/build/render/content.ts), so adding or deleting a row or column
 * gives it a new id and leaves its \meta{style:…} under the old one. The id
 * cannot be worked out from the source alone (the header's rendered text), so
 * the page carries the style over: before the edit it notes the table's place,
 * id and style; once the rebuilt page shows the table under a new id with no
 * style, it writes the style under the new id (column widths moved with the
 * columns) and removes the old entry, through the style route the styling UI
 * uses, in turn with the page's other writes.
 */
import type { TableOp } from "../../build/prose/table";
import { headers } from "./views";

const CARRY_KEY = "dev-table-style-carry";

interface Carry {
  readonly tree: string;
  readonly from: string;
  readonly style: string;
  readonly op: TableOp;
  /** The edited cell's column, or null for a row edit. */
  readonly column: number | null;
  /** Which of the page's styled tables it is, in document order. */
  readonly ordinal: number;
  readonly at: number;
}

/** How long a noted style waits for its rebuild. */
const CARRY_MS = 120_000;

const readCarry = (): Carry | null => {
  const raw = sessionStorage.getItem(CARRY_KEY);
  return raw === null ? null : JSON.parse(raw) as Carry;
};

const styledTables =(): HTMLTableElement[] => [...document.querySelectorAll<HTMLTableElement>("article table[data-style-id]")];

/** Before an edit of `cell`'s table: note its style, if it has one, to carry to its new id. */
export const noteTableStyle = (cell: HTMLElement, op: TableOp): void => {
  const table = cell.closest<HTMLTableElement>("table[data-style-id]");
  const style = table?.dataset["style"];
  const tree = table?.dataset["styleTree"];
  if (table === null || style === undefined || style === "" || tree === undefined) return;
  const row = cell.closest("tr");
  const cells = row === null ? [] : [...row.children].filter((c) => c.matches("td, th"));
  const column = cell.matches("td, th") ? cells.indexOf(cell) : null;
  const from = table.dataset["styleId"]!;
  const ordinal = styledTables().indexOf(table);
  // A second edit before the rebuild: the page still shows the first id and style, so the first edit's carry is folded in.
  const prior = readCarry();
  const folded = prior !== null && prior.tree === tree && prior.from === from && prior.ordinal === ordinal && Date.now() - prior.at <= CARRY_MS
    ? carriedStyle(prior.style, prior.op, prior.column)
    : style;
  const carry: Carry = { tree, from, style: folded, op, column, ordinal, at: Date.now() };
  sessionStorage.setItem(CARRY_KEY, JSON.stringify(carry));
};

/** `style`'s column widths after `op` at `column`: a new column takes the mean width, a deleted one its width away, a moved one its width along. */
export const carriedStyle = (style: string, op: TableOp, column: number | null): string =>
  style.split(/\s+/).map((token) => {
    if (!token.startsWith("cols=") || column === null) return token;
    const widths = token.slice("cols=".length).split(",").map(Number);
    if (widths.some((w) => !Number.isFinite(w))) return token;
    const mean = Math.round(widths.reduce((a, b) => a + b, 0) / Math.max(1, widths.length));
    const next = [...widths];
    switch (op) {
      case "col-before": { next.splice(column, 0, mean); break; }
      case "col-after": { next.splice(column + 1, 0, mean); break; }
      case "col-delete": { next.splice(column, 1); break; }
      case "col-left": {
        if (column > 0) [next[column - 1], next[column]] = [next[column]!, next[column - 1]!];
        break;
      }
      case "col-right": {
        if (column + 1 < next.length) [next[column], next[column + 1]] = [next[column + 1]!, next[column]!];
        break;
      }
      default: { break; }
    }
    return `cols=${next.join(",")}`;
  }).join(" ");

const postStyle = async (tree: string, id: string, body: string): Promise<void> => {
  const write = async (): Promise<void> => {
    const r = await fetch(`/__dev/style?tree=${encodeURIComponent(tree)}&id=${encodeURIComponent(id)}`, {
      method: "POST", headers: { ...headers(false), "Content-Type": "text/plain" }, body, signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`style write ${r.status}`);
    const answer = await r.json() as { edit?: { file: string; start: number; oldEnd: number; newEnd: number } | null };
    if (answer.edit) window.__sourceEdit?.shift?.(answer.edit);
  };
  await (window.__sourceEdit?.enqueue === undefined ? write() : window.__sourceEdit.enqueue(`trees/${tree}.tree`, write));
};

/** On a rebuilt page: the noted table under a new id and with no style gets the noted style, and the old entry goes. */
export const carryTableStyle = async (): Promise<void> => {
  const carry = readCarry();
  if (carry === null) return;
  // Too old to be this edit's rebuild: dropped.
  if (Date.now() - carry.at > CARRY_MS) { sessionStorage.removeItem(CARRY_KEY); return; }
  const table = styledTables()[carry.ordinal];
  // Not rebuilt yet (still the old id), or already styled: wait for the next page, or leave it.
  if (table === undefined || table.dataset["styleId"] === carry.from) return;
  sessionStorage.removeItem(CARRY_KEY);
  if ((table.dataset["style"] ?? "") !== "") return;
  try {
    await postStyle(carry.tree, table.dataset["styleId"]!, carriedStyle(carry.style, carry.op, carry.column));
    await postStyle(carry.tree, carry.from, "");
  } catch (error) {
    console.warn("the table's style was not carried to its new id", error);
  }
};
