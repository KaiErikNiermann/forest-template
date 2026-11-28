/**
 * toc-current.ts — mark the TOC entry of the section being read.
 *
 * Each TOC entry's `.link` names its section in `data-target` (`#n4`). The
 * current section is the last one, in document order, whose top has scrolled
 * past a reading line a quarter of the way down the viewport; nested sections
 * come after their parent, so the innermost one being read wins. At the bottom
 * of the page, where the last short sections can never reach the line, it is
 * the last section whose top is on screen.
 *
 * The entry gets `aria-current="location"` in the sidebar TOC and in the
 * floating panel's clone of it, and toc.css emphasises its text. A change is
 * announced with CURRENT_CHANGE_EVENT, so the panel can keep the entry in view.
 */

import { CURRENT_CHANGE_EVENT } from "./toc-float";

const ENTRY_SELECTOR = "nav#toc .link[data-target], .toc-float__body .link[data-target]";
const READING_LINE = 0.25; // fraction of the viewport height
const BOTTOM_SLACK = 2; // px; scroll positions are fractional

interface Section {
  readonly target: string;
  readonly el: HTMLElement;
}

const sectionsOf = (toc: HTMLElement): Section[] => {
  const seen = new Set<string>();
  const sections: Section[] = [];
  for (const link of toc.querySelectorAll<HTMLElement>(".link[data-target]")) {
    const target = link.dataset.target;
    if (!target?.startsWith("#") || seen.has(target)) continue;
    seen.add(target);
    const el = document.querySelector<HTMLElement>(target);
    if (el) sections.push({ target, el });
  }
  return sections;
};

/** The section being read, or null above the first one. */
const currentOf = (sections: readonly Section[]): string | null => {
  const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - BOTTOM_SLACK;
  const line = atBottom ? window.innerHeight : window.innerHeight * READING_LINE;
  let current: string | null = null;
  for (const { target, el } of sections) {
    // A section inside a closed <details> has no box; it cannot be the one read.
    if (!el.checkVisibility()) continue;
    if (el.getBoundingClientRect().top <= line) current = target;
  }
  return current;
};

// Module state, because the listeners are bound once and the page's TOC can be
// replaced under them: `refreshTocCurrent` swaps the sections they read.
let sections: readonly Section[] = [];
// Nothing is marked in a freshly rendered TOC, so null is the true start.
let marked: string | null = null;
let queued = false;

const update = (): void => {
  queued = false;
  const current = currentOf(sections);
  if (current === marked) return; // no DOM writes on an ordinary scroll frame
  marked = current;
  for (const link of document.querySelectorAll<HTMLElement>(ENTRY_SELECTOR)) {
    if (current !== null && link.dataset.target === current) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
  document.dispatchEvent(new Event(CURRENT_CHANGE_EVENT));
};

const schedule = (): void => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(update);
};

/** The window and document listeners; call once per page. */
export const setupTocCurrent = (): void => {
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  window.addEventListener("hashchange", schedule);
  // Opening or closing a section's <details> moves everything below it.
  document.addEventListener("toggle", schedule, true);
};

/** Re-read the page's TOC and sections, for the first render and after a content swap. */
export const refreshTocCurrent = (): void => {
  const toc = document.querySelector<HTMLElement>("nav#toc");
  sections = toc ? sectionsOf(toc) : [];
  marked = null;
  schedule();
};
