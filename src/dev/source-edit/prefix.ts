/*
 * The menu a backslash prefix opens while editing text (TASK-1.4): the
 * elements that may be inserted from here, filtered by what was typed after
 * the backslash, or the trees a link may name. Only the list and its keys live
 * here; text.ts decides what a choice does.
 */

import type { Insertion } from "../../build/prose/insertions";
import { addStyles } from "./core";
import { placeInView } from "./cell-editor";
import { menuRow } from "./menu-row";

/** How the menu names where each element would go. */
const AFTER: Readonly<Record<string, string>> = {
  p: "after this paragraph", li: "after this item", ul: "after the list", ol: "after the list",
  td: "after the table", th: "after the table", tr: "after the table", table: "after the table",
  blockquote: "after the quotation", subtree: "after the section", text: "at the caret",
};

/** One row of the menu: `key` names it to the caller, `code` is the monospace name beside the label, `where` the caption under it. */
export interface MenuRow {
  readonly key: string;
  readonly label: string;
  readonly code: string;
  readonly where: string;
}

export interface PrefixMenu {
  /** Show `rows` (or a note) under `at`; hides itself when there are none. */
  readonly show: (rows: readonly MenuRow[] | string, at: DOMRect) => void;
  readonly hide: () => void;
  readonly isOpen: () => boolean;
  /** Handle a key while open: true when the menu took it. */
  readonly key: (event: KeyboardEvent) => boolean;
  /** Take the menu off the page, for a menu that belongs to something closing. */
  readonly destroy: () => void;
}

/** The rows for `insertions` whose name starts with what was typed after the backslash. */
export const insertionRows = (insertions: readonly Insertion[], typed: string): MenuRow[] => {
  const lower = typed.toLowerCase();
  return insertions.filter((i) => i.name.startsWith(lower)).map((i) => ({
    key: i.name, label: i.label, code: `\\${i.name}`, where: AFTER[i.after] ?? `after the ${i.after}`,
  }));
};

addStyles(`
.dev-prefix-menu {
  /* A row scrolled into view keeps the menu's padding below or above it. */
  scroll-padding-block: 4px;
  position: absolute; z-index: 1000; min-inline-size: 15rem; max-inline-size: 22rem;
  display: flex; flex-direction: column; padding: 4px; margin: 0;
  font: 0.8125rem/1.25 system-ui, sans-serif; color: var(--text-color, #1b1b21);
  background: var(--bg-color, #fff); border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  border-radius: var(--radius-md, 6px); box-shadow: 0 6px 20px color-mix(in srgb, #000 18%, transparent);
}
.dev-prefix-menu[hidden] { display: none; }
/* Rows: menu-row.ts. */
.dev-prefix-note { padding: 4px 8px; font-size: 0.75rem; opacity: 0.75; }
`);

export const createPrefixMenu = (choose: (key: string) => void): PrefixMenu => {
  const menu = document.createElement("div");
  menu.className = "dev-prefix-menu";
  menu.setAttribute("role", "listbox");
  menu.hidden = true;
  // Pressing in the menu must not take focus from the text (that would commit it).
  menu.addEventListener("mousedown", (event) => event.preventDefault());
  document.body.append(menu);
  let shown: readonly MenuRow[] = [];
  let selected = 0;

  const mark = (): void => {
    for (const [i, row] of [...menu.querySelectorAll(".dev-prefix-item")].entries()) {
      row.setAttribute("aria-selected", String(i === selected));
      if (i === selected) row.scrollIntoView({ block: "nearest" });
    }
  };

  const row = (r: MenuRow, i: number): HTMLElement => {
    const item = menuRow("dev-prefix-item", "dev-prefix-where", r.label, r.code, r.where);
    item.dataset["name"] = r.key;
    // A pointer that moved over the row, not one the row appeared under: a menu opened from the
    // keyboard keeps its first row chosen even when it opens where the pointer happens to rest.
    item.addEventListener("pointermove", (event) => {
      if (event.movementX === 0 && event.movementY === 0) return;
      if (selected !== i) { selected = i; mark(); }
    });
    item.addEventListener("click", () => choose(r.key));
    return item;
  };

  const hide = (): void => {
    menu.hidden = true;
    shown = [];
  };

  const show = (rows: readonly MenuRow[] | string, at: DOMRect): void => {
    if (typeof rows === "string") {
      const note = document.createElement("div");
      note.className = "dev-prefix-note";
      note.textContent = rows;
      menu.replaceChildren(note);
      shown = [];
    } else {
      if (rows.length === 0) { hide(); return; }
      if (rows.map((r) => r.key).join(",") !== shown.map((r) => r.key).join(",")) selected = 0;
      shown = rows;
      menu.replaceChildren(...rows.map((r, i) => row(r, i)));
      mark();
    }
    menu.hidden = false;
    // Below the caret, or above it when there is more room there; inside what is on screen, scrolling within itself.
    placeInView(menu, at.left, at.bottom + 4, at.top - 4);
    menu.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  };

  const key = (event: KeyboardEvent): boolean => {
    if (menu.hidden) return false;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        if (shown.length === 0) return false;
        selected = (selected + (event.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
        mark();
        return true;
      }
      case "Enter":
      case "Tab": {
        const r = shown[selected];
        if (r === undefined) return false;
        choose(r.key);
        return true;
      }
      case "Escape": {
        hide();
        return true;
      }
      default: {
        return false;
      }
    }
  };

  return { show, hide, isOpen: () => !menu.hidden, key, destroy: () => { menu.remove(); } };
};
