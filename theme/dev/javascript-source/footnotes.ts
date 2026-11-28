/**
 * footnotes.ts — place a footnote's hover preview so nothing clips it.
 *
 * The preview used to be `position: absolute` inside its own `.footnote`,
 * centred on the marker with `left: 50%` and a `-50%` translate. Two things cut
 * it off. `section.block` sets `overflow-y: hidden`, which computes `overflow-x`
 * to `auto` — so an absolutely positioned descendant is clipped at the section's
 * box, and a footnote inside an indented child tree lost everything left of that
 * tree's edge. Whatever survived was then clipped again by `body`'s
 * `overflow-x: clip`. Centring also takes no account of the window: a marker
 * within half a preview-width of an edge put half the box off-screen.
 *
 * So the preview is `position: fixed` and placed from script. Fixed descendants
 * escape ancestor `overflow` entirely — the same reason popover.ts parks the
 * `\symref` popover on <body> — and `positionPopover` is that module's
 * positioner, reused verbatim: centre on the trigger, clamp inside the viewport,
 * flip above when the room below is too tight.
 *
 * The element itself stays a child of its `.footnote`, so the stylesheet keeps
 * both the `:hover`/`:focus-within` reveal and its transition; only left/top
 * come from here. The cost of `fixed` is that the box no longer scrolls with the
 * text under it, which is why the open preview is re-placed on scroll.
 */

import { positionPopover } from "./popover";

/** The preview currently under the pointer, if any — the one scroll must track. */
let open: HTMLElement | null = null;

/** Notes that already carry their listeners; content swaps re-run the hydration. */
const wired = new WeakSet<HTMLElement>();

const place = (note: HTMLElement): void => {
  if (!note.isConnected) return;
  const preview = note.querySelector<HTMLElement>(".footnote-preview");
  if (!preview) return;
  open = note;
  // `visibility: hidden` still lays the box out, so it measures at its real size
  // here and is already in the right place by the time it fades in.
  positionPopover(note.getBoundingClientRect(), preview);
};

/** Give every footnote under `root` its preview listeners, once per note. */
export const hydrateFootnotes = (root: Element): void => {
  if (open && !open.isConnected) open = null;
  for (const note of root.querySelectorAll<HTMLElement>(".footnote")) {
    if (wired.has(note)) continue;
    wired.add(note);
    note.addEventListener("mouseenter", () => { place(note); });
    note.addEventListener("focusin", () => { place(note); });
    note.addEventListener("mouseleave", () => { if (open === note) open = null; });
    note.addEventListener("focusout", () => { if (open === note) open = null; });
  }
};

/** The document and window listeners; call once per page. */
export const setupFootnotes = (): void => {
  // Capture, because the scroll that moves a footnote may be an inner scroller
  // (a wide table, a code block) whose scroll event never reaches the document
  // in the bubble phase. Passive: this only reads and repositions.
  document.addEventListener("scroll", () => { if (open) place(open); }, { capture: true, passive: true });
  window.addEventListener("resize", () => { if (open) place(open); });
};
