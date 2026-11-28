export interface Taxon {
    readonly taxon: string;
    /** How many trees (or `\taxon{…}` uses) in the forest name it; 0 for an unused default. */
    readonly uses: number;
}
/** Every plain `\taxon{…}` value in `source`, trimmed, in order. */
export declare function taxaIn(source: string): string[];
/**
 * `taxa` (one entry per use, repeats allowed) ranked by use count, ties by name,
 * then the `defaults` that none of them names.
 */
export declare function rankTaxa(taxa: Iterable<string>, defaults?: readonly string[]): readonly Taxon[];
