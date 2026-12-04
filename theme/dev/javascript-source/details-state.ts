/**
 * details-state.ts — carry every `<details>`' open state across a content swap.
 *
 * A rebuild swapped in place (forester.ts swapContent) replaces the page's
 * content with freshly built HTML, in which every tree and every collapsible
 * block is open or closed as the build has it. What the reader opened or
 * closed is read off the old content before the swap and put back on the new.
 *
 * The `id`s cannot pair the two: they are one running counter shared with
 * footnotes, artifacts and comments (src/build/render/index-pass.ts), so a
 * footnote added above shifts every id after it. A `<details>` is keyed by its
 * place among the `<details>` around it instead: one segment per level, the
 * tree's address (its `[slug]` link) where it has one, otherwise its index
 * among the unaddressed `<details>` of the same parent. An edit to prose or
 * math changes no key; adding or removing an anonymous subtree shifts only the
 * keys of its later unaddressed siblings.
 */

/** The address of the tree a `<details>` is, from its header's `[slug]` link. */
const addressOf = (details: HTMLDetailsElement): string | null =>
  details.querySelector(":scope > summary .header-caption > a.slug")?.getAttribute("href") ?? null;

/** Every `<details>` under `root`, keyed by its place among the `<details>` around it. */
const keyed = (root: Element): Map<string, HTMLDetailsElement> => {
  const keys = new Map<HTMLDetailsElement, string>();
  const anonymous = new Map<HTMLDetailsElement | null, number>();
  const out = new Map<string, HTMLDetailsElement>();
  const ambiguous = new Set<string>();
  // Document order visits a parent before its children, so its key is known.
  for (const details of root.querySelectorAll("details")) {
    const parent = details.parentElement?.closest("details") ?? null;
    const inRoot = parent !== null && root.contains(parent) ? parent : null;
    const address = addressOf(details);
    let segment = address;
    if (segment === null) {
      const index = anonymous.get(inRoot) ?? 0;
      anonymous.set(inRoot, index + 1);
      segment = `#${index}`;
    }
    const key = `${inRoot === null ? "" : keys.get(inRoot) ?? ""}/${segment}`;
    keys.set(details, key);
    // A key seen twice (one tree transcluded twice under one parent) is ambiguous: leave every copy as built.
    if (out.has(key) || ambiguous.has(key)) {
      out.delete(key);
      ambiguous.add(key);
    } else {
      out.set(key, details);
    }
  }
  return out;
};

/** The open state of every `<details>` under `root`, to restore after a swap. */
export const snapshotOpen = (root: Element): Map<string, boolean> =>
  new Map([...keyed(root)].map(([key, details]) => [key, details.open]));

/** Set every `<details>` under `root` that has a recorded state back to it. */
export const restoreOpen = (root: Element, state: ReadonlyMap<string, boolean>): void => {
  for (const [key, details] of keyed(root)) {
    const open = state.get(key);
    if (open !== undefined && details.open !== open) details.open = open;
  }
};
