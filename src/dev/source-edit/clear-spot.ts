/*
 * Where a small floating control (a formula's view switch) covers the least
 * text: each candidate box is scored by the area it shares with the line
 * boxes of the page's visible text, and the first with the least wins, so
 * candidates are listed in order of preference.
 */

/** A box in viewport coordinates. */
export interface Box { readonly left: number; readonly top: number; readonly width: number; readonly height: number }

const overlap = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left))
  * Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

/** The index of the candidate sharing the least area with `obstacles`; the earliest on a tie. */
export const clearestSpot = (candidates: readonly Box[], obstacles: readonly Box[]): number => {
  let best = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const [i, c] of candidates.entries()) {
    const score = obstacles.reduce((sum, o) => sum + overlap(c, o), 0);
    if (score < bestScore) { best = i; bestScore = score; }
  }
  return best;
};

/**
 * The line boxes of text in `root` that fall in the horizontal band `top`–`bottom`
 * (viewport px), skipping `except` (the control's own field). Elements wholly
 * outside the band are not walked into.
 */
export const textBoxesIn = (root: Element, top: number, bottom: number, except: Element): Box[] => {
  const boxes: Box[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (node instanceof Element) {
        if (node === except) return NodeFilter.FILTER_REJECT;
        const r = node.getBoundingClientRect();
        // display: contents and similar have no box of their own: look inside.
        if (r.width === 0 && r.height === 0) return NodeFilter.FILTER_SKIP;
        return r.bottom < top || r.top > bottom ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
      return (node.textContent ?? "").trim() === "" ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      if (r.bottom >= top && r.top <= bottom) boxes.push({ left: r.left, top: r.top, width: r.width, height: r.height });
    }
  }
  return boxes;
};
