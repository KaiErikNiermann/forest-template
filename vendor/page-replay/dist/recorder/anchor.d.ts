import type { PressTarget } from "../format.js";
/** Names the anchor of an element (a card id, a source span), or null when it has none. */
export type AnchorFn = (element: Element) => string | null | undefined;
/**
 * The anchored element for a press on `element`: the first of it and its ancestors that `anchor`
 * names, widened to the outermost ancestor that gets the same name. That makes both styles work:
 * `el.getAttribute("data-src")` (the element's own) and `el.closest("[data-src]")?.…` (the
 * closest, which answers the same for every descendant of the element it finds).
 */
export declare function anchoredElement(element: Element, anchor: AnchorFn): {
    readonly name: string;
    readonly element: Element;
} | undefined;
/** Where a press at (`x`, `y`) was in its anchored element's box, or undefined without an anchor. */
export declare function pressTarget(element: Element, anchor: AnchorFn, x: number, y: number): PressTarget | undefined;
