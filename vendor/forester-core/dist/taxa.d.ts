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
/** Taxon (lower case) → its primary abbreviation, accepted when typing `thm: Title`. */
export declare const TAXON_ABBREVIATIONS: Readonly<Record<string, string>>;
/**
 * A typed `taxon: Title` split into taxon and title: a known abbreviation becomes
 * its taxon, a known taxon or any short lower-case word is kept, and anything else
 * (no colon, a colon far in) is all title. Taxa come back in lower case.
 */
export declare function parseTaxonAndTitle(input: string): {
    taxon?: string;
    title: string;
};
/** The short label for a taxon: `custom` if given, else the built-in abbreviation, else its first three letters. */
export declare function taxonAbbreviation(taxon: string, custom?: string): string;
