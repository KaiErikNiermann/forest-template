/**
 * figure-carry.ts — which live d3 figures can survive a content swap.
 *
 * A figure that is built from the same markup before and after a rebuild would
 * draw the same picture, so the swap moves the running element into the new
 * content instead of letting a fresh copy render (and a simulation restart).
 * "Same markup" compares the figure as the build emitted it, before the runtime
 * rendered into it: the live element's own HTML no longer says what it was built from.
 */

/**
 * Pair each live figure with at most one fresh figure of identical built markup,
 * in document order (identical figures pair off first to first).
 *
 * @returns live index -> fresh index
 */
export const matchByMarkup = (live: readonly string[], fresh: readonly string[]): Map<number, number> => {
  const free = new Map<string, number[]>();
  for (const [index, markup] of fresh.entries()) {
    const queue = free.get(markup);
    if (queue) queue.push(index);
    else free.set(markup, [index]);
  }
  const pairs = new Map<number, number>();
  for (const [index, markup] of live.entries()) {
    const target = free.get(markup)?.shift();
    if (target !== undefined) pairs.set(index, target);
  }
  return pairs;
};
