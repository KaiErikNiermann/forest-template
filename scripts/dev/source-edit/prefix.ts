/*
 * The menu a backslash prefix opens while editing text (TASK-1.4): the
 * elements that may be inserted from here, filtered by what was typed after
 * the backslash. Only the list and its keys live here; text.ts decides what a
 * choice does.
 */

import type { Insertion } from "../../build/prose/insertions";
import { addStyles } from "./core";

/** How the menu names where each element would go. */
const AFTER: Readonly<Record<string, string>> = {
  p: "after this paragraph", li: "after this item", ul: "after the list", ol: "after the list",
  td: "after the table", th: "after the table", tr: "after the table", table: "after the table",
  blockquote: "after the quotation", subtree: "after the section",
};

export interface PrefixMenu {
  /** Show `insertions` whose name starts with `typed`, under `at`; hides itself when none match. */
  readonly show: (insertions: readonly Insertion[] | string, typed: string, at: DOMRect) => void;
  readonly hide: () => void;
  readonly isOpen: () => boolean;
  /** Handle a key while open: true when the menu took it. */
  readonly key: (event: KeyboardEvent) => boolean;
}

addStyles(`
.dev-prefix-menu {
  position: absolute; z-index: 1000; min-inline-size: 15rem; max-inline-size: 22rem;
  display: flex; flex-direction: column; padding: 4px; margin: 0;
  font: 0.8125rem/1.25 system-ui, sans-serif; color: var(--text-color, #1b1b21);
  background: var(--bg-color, #fff); border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  border-radius: var(--radius-md, 6px); box-shadow: 0 6px 20px color-mix(in srgb, #000 18%, transparent);
}
.dev-prefix-menu[hidden] { display: none; }
.dev-prefix-item {
  display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 12px;
  min-block-size: 26px; padding-inline: 8px; border-radius: 4px; cursor: pointer;
}
.dev-prefix-item[aria-selected="true"] { background: color-mix(in srgb, var(--link-color, #174d8b) 14%, transparent); }
.dev-prefix-item code { font: 0.75rem/1 ui-monospace, monospace; opacity: 0.75; }
.dev-prefix-where { grid-column: 1 / -1; margin-block-start: -2px; padding-block-end: 4px; font-size: 0.75rem; opacity: 0.7; }
.dev-prefix-note { padding: 4px 8px; font-size: 0.75rem; opacity: 0.75; }
`);

export const createPrefixMenu = (choose: (insertion: Insertion) => void): PrefixMenu => {
  const menu = document.createElement("div");
  menu.className = "dev-prefix-menu";
  menu.setAttribute("role", "listbox");
  menu.hidden = true;
  // Pressing in the menu must not take focus from the text (that would commit it).
  menu.addEventListener("mousedown", (event) => event.preventDefault());
  document.body.append(menu);
  let shown: Insertion[] = [];
  let selected = 0;

  const mark = (): void => {
    for (const [i, row] of [...menu.querySelectorAll(".dev-prefix-item")].entries()) row.setAttribute("aria-selected", String(i === selected));
  };

  const row = (insertion: Insertion, i: number): HTMLElement => {
    const item = document.createElement("div");
    item.className = "dev-prefix-item";
    item.setAttribute("role", "option");
    item.dataset["name"] = insertion.name;
    const label = document.createElement("span");
    label.textContent = insertion.label;
    const name = document.createElement("code");
    name.textContent = `\\${insertion.name}`;
    const where = document.createElement("span");
    where.className = "dev-prefix-where";
    where.textContent = AFTER[insertion.after] ?? `after the ${insertion.after}`;
    item.append(label, name, where);
    item.addEventListener("mouseenter", () => { selected = i; mark(); });
    item.addEventListener("click", () => choose(insertion));
    return item;
  };

  const hide = (): void => {
    menu.hidden = true;
    shown = [];
  };

  const show = (insertions: readonly Insertion[] | string, typed: string, at: DOMRect): void => {
    if (typeof insertions === "string") {
      const note = document.createElement("div");
      note.className = "dev-prefix-note";
      note.textContent = insertions;
      menu.replaceChildren(note);
      shown = [];
    } else {
      const lower = typed.toLowerCase();
      const matching = insertions.filter((i) => i.name.startsWith(lower));
      if (matching.length === 0) { hide(); return; }
      if (matching.map((i) => i.name).join(",") !== shown.map((i) => i.name).join(",")) selected = 0;
      shown = matching;
      menu.replaceChildren(...matching.map((insertion, i) => row(insertion, i)));
      mark();
    }
    menu.hidden = false;
    // Below the caret, kept inside the viewport's width.
    const width = menu.offsetWidth;
    const left = Math.max(4, Math.min(at.left, document.documentElement.clientWidth - width - 4));
    menu.style.left = `${left + window.scrollX}px`;
    menu.style.top = `${at.bottom + 4 + window.scrollY}px`;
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
        const insertion = shown[selected];
        if (insertion === undefined) return false;
        choose(insertion);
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

  return { show, hide, isOpen: () => !menu.hidden, key };
};
