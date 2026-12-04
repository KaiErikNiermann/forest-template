/**
 * The rendered page side of the AST view: find the element a node produced
 * through the page's `data-src` spans, mark it, and turn a click on the page
 * into the span under the pointer.
 */
import { parseSourceSpan, type SourceSpan } from "../../build/source-span";

const HIT = "data-ast-hit";
const STYLE_ID = "ast-view-hit-style";

/** The page's own stylesheet gets one rule for the mark, in its own colours. */
const ensureStyle = (doc: Document): void => {
  if (doc.getElementById(STYLE_ID) !== null) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `[${HIT}] { outline: 2px solid var(--link-color); outline-offset: 2px; border-radius: 2px; }`;
  doc.head.append(style);
};

const spanOf = (el: Element): SourceSpan | null => parseSourceSpan((el as HTMLElement).dataset["src"] ?? "");

/**
 * The element for bytes `start`-`end` of `file`: one whose span is exactly
 * that, else the smallest whose span contains it (text and inline math have
 * no element of their own; their paragraph does).
 */
export const elementFor = (doc: Document, file: string, start: number, end: number): HTMLElement | null => {
  let best: { el: HTMLElement; size: number } | null = null;
  for (const el of doc.querySelectorAll<HTMLElement>("[data-src]")) {
    const span = spanOf(el);
    if (span?.file !== file || span.start > start || span.end < end) continue;
    const size = span.end - span.start;
    if (best === null || size < best.size) best = { el, size };
  }
  return best?.el ?? null;
};

/** Mark `el` (and only it) and bring it into view; null clears the mark. */
export const mark = (doc: Document, el: HTMLElement | null): void => {
  // A page still loading or being replaced has no head yet (the DOM's types say it always has one): it is
  // marked when it has loaded (View.svelte attach).
  const head: HTMLHeadElement | null = doc.querySelector("head");
  if (head === null) return;
  ensureStyle(doc);
  for (const old of doc.querySelectorAll(`[${HIT}]`)) old.removeAttribute(HIT);
  if (el === null) return;
  el.setAttribute(HIT, "");
  el.scrollIntoView({ block: "center", behavior: "smooth" });
};

/**
 * Whether `target` is an element. Not `instanceof Element`: the page is in an
 * iframe, and its elements come from that window's `Element`, not ours.
 */
const isElement = (target: EventTarget | null): target is Element =>
  target !== null && (target as Node).nodeType === 1;

/** The span of `file` nearest above `target` in the page, if any. */
export const spanAt = (target: EventTarget | null, file: string): SourceSpan | null => {
  let el = isElement(target) ? target.closest("[data-src]") : null;
  while (el !== null) {
    const span = spanOf(el);
    if (span?.file === file) return span;
    el = el.parentElement?.closest("[data-src]") ?? null;
  }
  return null;
};
