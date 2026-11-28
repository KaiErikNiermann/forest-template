/**
 * The titles shown after a `\transclude{id}`, `\import{id}` or `\export{id}`, so a
 * reader sees what is pulled in without opening it: `(thm: Cantor's theorem)`. One
 * implementation for every editor (the language server serves them as inlay hints).
 */
import type { ForestTree } from './completion.js';
export interface TransclusionHint {
    /** Offset just past the command's closing brace, where the hint goes. */
    readonly offset: number;
    readonly label: string;
}
/**
 * A hint per transclusion, import and export in `text` (outside comments and verbatim
 * text) whose target has a title other than its address. None when the line carries a
 * `%` comment after the command: the author wrote their own note there. `abbreviations`
 * overrides the built-in taxon abbreviations, keyed by lower-case taxon.
 */
export declare function transclusionHints(text: string, trees: readonly ForestTree[], abbreviations?: Readonly<Record<string, string>>): TransclusionHint[];
