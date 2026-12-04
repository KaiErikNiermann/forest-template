/*
 * The mark for "this block": a flat band across the whole content column
 * (the article's content box), as tall as the block plus REGION_PAD above and
 * below. Every block gets the same width, so the band's height alone says how
 * much is meant: a list item, a whole list, a quote, a subsection. The band
 * is an overlay that takes no pointer input, so it never changes layout or
 * what a tap hits; it follows the block through resizes until removed.
 */

import { addStyles } from "./core";
import { follow } from "./flip";

/** How far the band reaches past the block's top and bottom, in CSS px. */
export const REGION_PAD = 4;

addStyles(`
.dev-region {
  /* No z-index: it paints over the page's text (lightly) and under the editors' controls. */
  position: absolute; pointer-events: none;
  border-radius: var(--radius-md, 6px);
  background: color-mix(in srgb, var(--link-color, #174d8b) 14%, transparent);
}
/* Under the pointer, before anything is chosen: the same band, lighter. */
.dev-region--hover { background: color-mix(in srgb, var(--link-color, #174d8b) 7%, transparent); }
`);

export interface Region {
  /** Put the band where the block is now (after a layout change it cannot see). */
  readonly place: () => void;
  readonly remove: () => void;
}

/** The content box of the column `el` sits in, in viewport coordinates. */
const columnOf = (el: HTMLElement): { left: number; right: number } => {
  const column = el.closest("article") ?? document.body;
  const rect = column.getBoundingClientRect();
  const style = getComputedStyle(column);
  return {
    left: rect.left + Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.borderLeftWidth),
    right: rect.right - Number.parseFloat(style.paddingRight) - Number.parseFloat(style.borderRightWidth),
  };
};

/** Mark `el` with a band across its column until `remove` is called: "lifted" for a block being moved, "hover" for the block under the pointer. */
export const showRegion = (el: HTMLElement, kind: "lifted" | "hover" = "lifted"): Region => {
  const band = document.createElement("div");
  band.className = kind === "hover" ? "dev-region dev-region--hover" : "dev-region";
  band.setAttribute("aria-hidden", "true");
  const place = (): void => {
    const rect = el.getBoundingClientRect();
    const { left, right } = columnOf(el);
    band.style.insetBlockStart = `${rect.top - REGION_PAD + window.scrollY}px`;
    band.style.insetInlineStart = `${left + window.scrollX}px`;
    band.style.inlineSize = `${Math.max(0, right - left)}px`;
    band.style.blockSize = `${rect.height + 2 * REGION_PAD}px`;
  };
  const observer = new ResizeObserver(place);
  observer.observe(el);
  window.addEventListener("resize", place);
  document.body.append(band);
  place();
  // A move of the block (or of what is above it) slides the band with it.
  const unfollow = follow(band, place);
  return {
    place,
    remove: () => {
      unfollow();
      observer.disconnect();
      window.removeEventListener("resize", place);
      band.remove();
    },
  };
};
