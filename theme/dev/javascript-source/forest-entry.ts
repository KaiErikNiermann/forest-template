/**
 * One entry of forest.json, the tree list the build writes next to the pages,
 * and the label the command palettes show for it. Shared by the site palette
 * (forester.ts) and the flow board's (theme/flow/), so a tree reads the same in
 * both.
 */
export interface ForestEntry {
  title: string | null;
  uri: string;
  taxon: string | null;
  tags?: string[] | null;
  route: string;
}

/** "Taxon. Title [uri]", dropping whichever of taxon and title is missing. */
export const entryLabel = (entry: ForestEntry): string => {
  const title = entry.taxon
    ? (entry.title ? `${entry.taxon}. ${entry.title}` : entry.taxon)
    : (entry.title ?? "Untitled");
  return `${title} [${entry.uri}]`;
};

/** Trees tagged `top`, which the palettes list in their own section first. */
export const isTopTree = (entry: ForestEntry): boolean => entry.tags?.includes("top") ?? false;
