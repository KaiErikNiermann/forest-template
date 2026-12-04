/*
 * One row of the editors' pick lists (the + palette in insert.ts, the \ menu
 * in prefix.ts): a title, a monospace tag at the end and, when there is one, a
 * caption under the title. The tag spans both lines, so it is centred on the
 * row whether or not a caption wraps under it. Both menus draw their rows here,
 * so the two cannot drift apart again (they did: the \ menu kept a caption
 * across both columns, which pushed the tag up to the title's line).
 */
import { addStyles } from "./core";

addStyles(`
.dev-menu-row {
  display: grid; grid-template-columns: 1fr auto; align-items: center; column-gap: 12px; flex: none;
  min-block-size: 28px; padding-inline: 8px; border-radius: 4px; cursor: pointer;
}
.dev-menu-title {
  padding-block-start: 4px;
}
.dev-menu-row[aria-selected="true"] { background: color-mix(in srgb, var(--link-color, #174d8b) 14%, transparent); }
.dev-menu-row > code { grid-column: 2; grid-row: 1 / span 2; font: 0.75rem/1 ui-monospace, monospace; opacity: 0.75; }
.dev-menu-where { grid-column: 1; margin-block-start: -2px; padding-block-end: 4px; font-size: 0.75rem; opacity: 0.7; }
@media (pointer: coarse) { .dev-menu-row { min-block-size: 44px; } }
`);

/** A row with `className` beside the shared one (each menu's tests and code find rows by their own), its caption with `whereClass`; an empty tag or caption is left out. */
export const menuRow = (className: string, whereClass: string, label: string, tag: string, where: string): HTMLDivElement => {
  const item = document.createElement("div");
  item.className = `dev-menu-row ${className}`;
  item.setAttribute("role", "option");
  const title = document.createElement("span");
  title.textContent = label;
  // consistent padding with the caption, which is 4px from the bottom of the row
  title.className = `dev-menu-title`;
  item.append(title);
  if (tag !== "") {
    const code = document.createElement("code");
    code.textContent = tag;
    item.append(code);
  }
  if (where !== "") {
    const caption = document.createElement("span");
    caption.className = `dev-menu-where ${whereClass}`;
    caption.textContent = where;
    item.append(caption);
  }
  return item;
};
