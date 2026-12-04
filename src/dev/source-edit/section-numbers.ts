/**
 * Section numbers on the page, kept in step with what the page shows before
 * the rebuild (TASK-1.15): a previewed or staged move of a numbered subsection,
 * and a changed taxon, leave the labels as the build wrote them. This reads the
 * sections from the DOM, runs the build's own rule over them
 * (build/render/section-numbers.ts) and writes each heading's label again, the
 * way the build would have written it.
 *
 * The sections carry what the DOM does not show by itself as attributes
 * (`data-unnumbered`, `data-backmatter`, `data-number`, `data-taxon`; see
 * renderSection). What the page cannot know: a section the build left out
 * (`hidden-when-empty` with no content) still counts in the build's numbers.
 */
import { NBSP, numberSections, shouldNumberSection, taxonLabel, type SectionSpec } from "../../build/render/section-numbers";

const SECTION = "section.block";

/** The label's span in a section's own heading, or null (a section drawn without one; while its heading is edited the span sits in a hidden wrapper). */
const labelOf = (section: HTMLElement): HTMLElement | null =>
  section.querySelector<HTMLElement>(":scope > details > summary > header > h1 .taxon");

/** The sections directly under `section` (those whose nearest section ancestor it is), leaving out backmatter. */
const childrenOf = (section: HTMLElement): HTMLElement[] =>
  [...section.querySelectorAll<HTMLElement>(SECTION)].filter((el) => el.parentElement?.closest(SECTION) === section && el.dataset["backmatter"] === undefined);

const specOf = (section: HTMLElement): SectionSpec<HTMLElement> => ({
  ref: section,
  unnumbered: section.dataset["unnumbered"] !== undefined,
  number: section.dataset["number"] ?? "",
  main: childrenOf(section).map(specOf),
  back: [],
});

/** The page's top-level section that holds `el` (the document's root tree, or a tree shown beside it), if any. */
const rootOf = (el: Element): HTMLElement | null => {
  let top: HTMLElement | null = null;
  for (let s = el.closest<HTMLElement>(SECTION); s !== null; s = s.parentElement?.closest<HTMLElement>(SECTION) ?? null) top = s;
  return top;
};

/** Write `section`'s heading label as the build would, when it differs. */
const showLabel = (section: HTMLElement, label: string): void => {
  const span = labelOf(section);
  if (span !== null && span.textContent !== label) span.textContent = label;
};

/**
 * Number the sections of each page root that holds one of `near`, as the build
 * would number them now, and write the labels that differ.
 */
export const renumberSections = (...near: readonly (Element | null)[]): void => {
  const roots = new Set<HTMLElement>();
  for (const el of near) {
    const root = el === null ? null : rootOf(el);
    if (root !== null && root.dataset["backmatter"] === undefined) roots.add(root);
  }
  for (const root of roots) {
    for (const [section, facts] of numberSections(specOf(root))) {
      const explicit = section.dataset["number"] ?? "";
      const shown = shouldNumberSection(facts, explicit !== "");
      showLabel(section, taxonLabel(section.dataset["taxon"] ?? "", shown, explicit === "" ? facts.structural : explicit, "", `.${NBSP}`));
    }
  }
};
