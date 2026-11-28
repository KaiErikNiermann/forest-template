export interface MetaKeySuggestion {
    /** What to insert: a whole key, or a `prefix:` for the namespaced ones. */
    readonly key: string;
    /** True for a `prefix:` standing in for keys that carry a payload after the colon. */
    readonly namespaced: boolean;
}
/**
 * Meta keys to offer, most useful first: the builtins in their declared order,
 * then everything the workspace itself uses, ranked by how often it is used —
 * a key written 70 times is a convention, one written once may be a typo.
 */
export declare function collectMetaKeys(forestMetas: readonly Readonly<Record<string, string>>[], docText: string, builtins?: readonly string[]): readonly MetaKeySuggestion[];
