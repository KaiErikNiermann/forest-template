/**
 * What a new tree contains and how another tree includes it, for every host that
 * creates trees. Allocation is `nextAddress` (addresses.ts) or `forester new`; this
 * fills in the frontmatter and body.
 */
export interface NewTreeFields {
    /** ISO 8601 without milliseconds, e.g. `2026-11-28T16:05:00Z`. */
    readonly date: string;
    readonly author?: string | undefined;
    readonly taxon?: string | undefined;
    readonly title?: string | undefined;
    /** Text to move into the tree (a selection), blocks joined by a blank line. */
    readonly body?: readonly string[];
}
/** `now` as the ISO 8601 date a tree's `\date` takes: seconds precision, UTC. */
export declare function treeDate(now: Date): string;
/**
 * `stub` (what `forester new` or a template wrote, possibly empty) with the fields it
 * lacks appended: date, then author and a blank line, then taxon, title and a blank
 * line, then the body. A field the stub already has is left as the template wrote it.
 */
export declare function newTreeContent(stub: string, fields: NewTreeFields): string;
/** The source that transcludes the tree at `address`, on a line of its own. */
export declare function transcludeSource(address: string): string;
