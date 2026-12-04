/**
 * numbering.ts — ports the `tree-taxon-with-number` / `contextual-number` XSLT
 * modes and the `should-number` predicate (tree.xsl:84-180).
 *
 * The structural `xsl:number level=multiple` result is precomputed per tree in
 * index-pass.ts (`RenderIndex.numberOf`); here we apply the display gating and
 * assemble the taxon-prefixed string. All output is plain text, exactly as the
 * XSLT emits (callers wrap it in spans/anchors).
 */
import type { FrTree } from "./ast";
import type { RenderIndex } from "./context";
import { contextualLabel, shouldNumberSection, taxonLabel } from "./section-numbers";

export { NBSP } from "./section-numbers";

export interface TaxonParams {
  readonly suffix: string;
  readonly taxon: string;
  readonly number: string;
  readonly fallbackNumber: string;
  readonly inBackmatter: boolean;
}

const defaults = (tree: FrTree, index: RenderIndex, p: Partial<TaxonParams>): TaxonParams => ({
  suffix: p.suffix ?? "",
  taxon: p.taxon ?? tree.frontmatter.taxon ?? "",
  number: p.number ?? tree.frontmatter.number ?? "",
  fallbackNumber: p.fallbackNumber ?? "",
  inBackmatter: p.inBackmatter ?? index.inBackmatter(tree),
});

/** `should-number` (the rule itself is in section-numbers.ts, shared with the dev page). */
export const shouldNumber = (tree: FrTree, index: RenderIndex, params: TaxonParams): boolean =>
  shouldNumberSection(
    {
      isRoot: index.isRoot(tree),
      inBackmatter: params.inBackmatter,
      explicitlyUnnumbered: index.explicitlyUnnumbered(tree),
      siblings: index.siblingTreeCount(tree),
      children: index.childTreeCount(tree),
    },
    params.number !== "",
  );

/** `mode="tree-taxon-with-number"` — taxon prefix + (number | fallback) + suffix. */
export const taxonWithNumber = (
  tree: FrTree,
  index: RenderIndex,
  partial: Partial<TaxonParams> = {},
): string => {
  const p = defaults(tree, index, partial);
  return taxonLabel(p.taxon, shouldNumber(tree, index, p), p.number === "" ? index.numberOf(tree) : p.number, p.fallbackNumber, p.suffix);
};

/** `mode="contextual-number"` — like above but no taxon prefix. */
export const contextualNumber = (
  tree: FrTree,
  index: RenderIndex,
  partial: Partial<TaxonParams> = {},
): string => {
  const p = defaults(tree, index, partial);
  return contextualLabel(shouldNumber(tree, index, p), p.number === "" ? index.numberOf(tree) : p.number, p.fallbackNumber, p.suffix);
};
