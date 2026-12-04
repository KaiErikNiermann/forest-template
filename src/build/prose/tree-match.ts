/**
 * Which trees a link being typed on the page may name, and in what order: the
 * language server's link completions (@forester/core treeEntries, served by
 * /__dev/lsp-completion) narrowed by what was typed after `[[`. The server returns
 * every tree, as an LSP client filters itself; this is that client's filter.
 */
import type { CompletionEntry } from "@forester/core";

export interface TreeChoice {
  readonly id: string;
  readonly title: string;
  readonly taxon: string;
}

/**
 * The trees among `entries` whose address, title or taxon hold every word of
 * `query` (case-insensitive), best first: the address itself, then an address
 * or title starting with the query, then the rest in the server's order; at most
 * `limit` of them.
 */
export const matchTrees = (entries: readonly CompletionEntry[], query: string, limit = 12): TreeChoice[] => {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter((w) => w !== "");
  const rank = (c: TreeChoice): number => {
    const id = c.id.toLowerCase();
    if (q === "" || id === q) return id === q ? 0 : 3;
    if (id.startsWith(q)) return 1;
    return c.title.toLowerCase().startsWith(q) ? 2 : 3;
  };
  return entries
    .filter((e) => e.kind === "tree")
    .map((e) => ({ id: e.insertText, title: e.documentation ?? "", taxon: e.description ?? "", hay: (e.filterText ?? e.insertText).toLowerCase() }))
    .filter((c) => words.every((w) => c.hay.includes(w)))
    .map((c, order) => ({ choice: { id: c.id, title: c.title, taxon: c.taxon }, order }))
    .sort((a, b) => rank(a.choice) - rank(b.choice) || a.order - b.order)
    .slice(0, limit)
    .map((c) => c.choice);
};
