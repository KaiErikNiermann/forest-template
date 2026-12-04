/**
 * section-numbers.ts — the section-numbering rule, as pure functions over a
 * plain tree of sections (no imports, so the build and the dev page share it:
 * the build runs it over the parsed document, the page over its own DOM while
 * a section move is previewed).
 *
 * The rule ports `xsl:number level=multiple` and the `should-number` predicate
 * (tree.xsl:84-180): each container counts its counted children from 1 and
 * prefixes its own number; a section is shown with its number unless it is the
 * root, sits in a backmatter, is unnumbered itself or by an ancestor, or is
 * the only child of a container that has at most one child of its own.
 */

export const NBSP = " ";

/** One section as the rule sees it. */
export interface SectionSpec<T> {
  /** What the caller calls this section by (a tree, an element): the key of the result. */
  readonly ref: T;
  /** `numbered="false"` or `toc="false"` on this section itself. */
  readonly unnumbered: boolean;
  /** The frontmatter's own `\number{…}`, or "". */
  readonly number: string;
  /** Child sections in the main matter, in order. */
  readonly main: readonly SectionSpec<T>[];
  /** Child sections in the backmatter, in order. */
  readonly back: readonly SectionSpec<T>[];
}

/** What the rule derives for one section. */
export interface SectionFacts {
  /** The structural number ("2.1"), or "" for a section that is not counted. */
  readonly structural: string;
  readonly isRoot: boolean;
  readonly inBackmatter: boolean;
  /** This section or an ancestor is unnumbered. */
  readonly explicitlyUnnumbered: boolean;
  /** How many sections its container holds (itself included). */
  readonly siblings: number;
  /** How many main-matter sections it holds. */
  readonly children: number;
}

/** A counted section takes part in its container's numbering. */
const isCounted = (spec: Pick<SectionSpec<unknown>, "unnumbered">): boolean => !spec.unnumbered;

/** `should-number` — mind XPath precedence: `and` binds tighter than `or`. */
export const shouldNumberSection = (
  facts: Pick<SectionFacts, "isRoot" | "inBackmatter" | "explicitlyUnnumbered" | "siblings" | "children">,
  hasExplicitNumber: boolean,
): boolean => {
  if (hasExplicitNumber) return true;
  const implicitlyUnnumbered = facts.siblings === 1 && facts.children <= 1;
  return !facts.inBackmatter && !facts.isRoot && !facts.explicitlyUnnumbered && !implicitlyUnnumbered;
};

/** Number every section under `root` (`root` itself is the document root, which is never numbered). */
export const numberSections = <T>(root: SectionSpec<T>): Map<T, SectionFacts> => {
  const out = new Map<T, SectionFacts>();
  const walk = (
    spec: SectionSpec<T>,
    structural: string,
    siblings: number,
    isRoot: boolean,
    ancestorUnnumbered: boolean,
    inBackmatter: boolean,
    segments: readonly number[],
  ): void => {
    const unnumbered = ancestorUnnumbered || spec.unnumbered;
    out.set(spec.ref, { structural, isRoot, inBackmatter, explicitlyUnnumbered: unnumbered, siblings, children: spec.main.length });
    const recurse = (container: readonly SectionSpec<T>[], back: boolean): void => {
      let counter = 0;
      for (const child of container) {
        const counted = isCounted(child);
        let childSegments = segments;
        if (counted) {
          counter += 1;
          childSegments = [...segments, counter];
        }
        walk(child, counted ? childSegments.join(".") : "", container.length, false, unnumbered, back, childSegments);
      }
    };
    recurse(spec.main, inBackmatter);
    recurse(spec.back, true);
  };
  walk(root, "", 1, true, false, false, []);
  return out;
};

/** The taxon prefix, the number (or fallback) and the suffix, as `tree-taxon-with-number` joins them. */
export const taxonLabel = (taxon: string, shown: boolean, number: string, fallbackNumber: string, suffix: string): string => {
  let out = "";
  if (taxon !== "") {
    out += taxon;
    if (shown || fallbackNumber !== "") out += NBSP;
  }
  if (shown) out += number;
  else if (fallbackNumber !== "") out += fallbackNumber;
  if (taxon !== "" || fallbackNumber !== "" || shown) out += suffix;
  return out;
};

/** The number alone, with its suffix, as `contextual-number` writes it. */
export const contextualLabel = (shown: boolean, number: string, fallbackNumber: string, suffix: string): string => {
  let out = "";
  if (shown) out += number;
  else if (fallbackNumber !== "") out += fallbackNumber;
  if (fallbackNumber !== "" || shown) out += suffix;
  return out;
};
