/**
 * toc-expand.ts — the TOC's chevrons mirror the trees' open state, both ways.
 *
 * Each TOC entry that has children carries a `.toc-toggle` button beside its
 * `.link`, whose `data-target` names the tree's `<details>` (`#n4`). The
 * button's `aria-expanded` is the tree's `open`, and toc.css shows the entry's
 * children only while it is "true", so the TOC lists exactly what the page has
 * open. A tree opened or closed on the page (its summary, a jump that opens the
 * trees above its target, a script) updates the entry in the sidebar TOC and in
 * the floating panel's clone of it; pressing a chevron in either opens or
 * closes the tree itself, and the tree's own toggle event updates the chevrons.
 *
 * The build renders each button in the state it gives the `<details>`, so the
 * first paint already matches; `refreshTocExpand` re-reads every tree after a
 * content swap or anything else that opened one before the listeners ran.
 */

const TOGGLE_SELECTOR = "nav#toc .toc-toggle, .toc-float__body .toc-toggle";

/** The `data-target` of the entry a toggle belongs to: its sibling `.link`. */
const targetOf = (toggle: Element): string | undefined =>
  toggle.parentElement?.querySelector<HTMLElement>(":scope > .link[data-target]")?.dataset.target;

/** The tree a target names, if it is a `<details>` on this page. */
const detailsOf = (target: string | undefined): HTMLDetailsElement | null => {
  if (!target?.startsWith("#")) return null;
  const el = document.getElementById(target.slice(1));
  return el instanceof HTMLDetailsElement ? el : null;
};

const setExpanded = (toggle: Element, open: boolean): void => {
  const value = open ? "true" : "false";
  // Compare first: a toggle event per tree on load would otherwise restyle the TOC for nothing.
  if (toggle.getAttribute("aria-expanded") !== value) toggle.setAttribute("aria-expanded", value);
};

/** Every toggle, in both copies of the TOC, whose entry names `target`. */
const togglesFor = (target: string): Element[] =>
  [...document.querySelectorAll(TOGGLE_SELECTOR)].filter((t) => targetOf(t) === target);

const onTreeToggle = (e: Event): void => {
  const details = e.target;
  if (!(details instanceof HTMLDetailsElement) || details.id === "") return;
  for (const toggle of togglesFor(`#${details.id}`)) setExpanded(toggle, details.open);
};

const onToggleClick = (e: MouseEvent): void => {
  const toggle = e.target instanceof Element ? e.target.closest(".toc-toggle") : null;
  if (!toggle) return;
  const details = detailsOf(targetOf(toggle));
  // The tree's toggle event updates this chevron and its copy in the other TOC.
  if (details) details.open = !details.open;
};

/** The document listeners; call once per page. */
export const setupTocExpand = (): void => {
  // `toggle` does not bubble; a capturing listener on the document sees every tree's.
  document.addEventListener("toggle", onTreeToggle, true);
  document.addEventListener("click", onToggleClick);
};

/** Set every chevron from its tree, for the first render and after a content swap. */
export const refreshTocExpand = (): void => {
  for (const toggle of document.querySelectorAll(TOGGLE_SELECTOR)) {
    const details = detailsOf(targetOf(toggle));
    if (details) setExpanded(toggle, details.open);
  }
};
