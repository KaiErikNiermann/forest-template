// Finds the element a press landed on that the host calls anchored, and where in its box the
// press was, so a replay can aim at the same spot after the layout moved.
/**
 * The anchored element for a press on `element`: the first of it and its ancestors that `anchor`
 * names, widened to the outermost ancestor that gets the same name. That makes both styles work:
 * `el.getAttribute("data-src")` (the element's own) and `el.closest("[data-src]")?.…` (the
 * closest, which answers the same for every descendant of the element it finds).
 */
export function anchoredElement(element, anchor) {
    let node = element;
    while (node !== null) {
        const name = anchor(node);
        if (typeof name === "string" && name !== "") {
            let outer = node;
            while (outer.parentElement !== null && anchor(outer.parentElement) === name)
                outer = outer.parentElement;
            return { name, element: outer };
        }
        node = node.parentElement;
    }
    return undefined;
}
/** Where a press at (`x`, `y`) was in its anchored element's box, or undefined without an anchor. */
export function pressTarget(element, anchor, x, y) {
    const found = anchoredElement(element, anchor);
    if (found === undefined)
        return undefined;
    const box = found.element.getBoundingClientRect();
    return { anchor: found.name, dx: x - box.left, dy: y - box.top, w: box.width, h: box.height };
}
//# sourceMappingURL=anchor.js.map