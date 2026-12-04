/**
 * The `%! sig` macro-signature grammar: a comment line above a `\def` that declares
 * what each argument of a custom construct accepts.
 *
 *   %! sig \embed(opts: flags{mode: image|code|raw, width?: number, align?: left|center|right}, target: @artifact-ref, caption?: content)
 *
 * `kind` is one of: `a|b|c` (an enum, pipe-separated), `number`, `content` (forester
 * content, no scalar constraint), `opaque` (no checks), `@source` (a value set each
 * host resolves itself: @language @figure @taxon @meta-key @tree-id @artifact-ref
 * @bib-ref), or `flags{ k: kind, k2?: kind }` (a whitespace-separated flag string
 * whose first field is the bareword positional and the rest `key=value`).
 *
 * A signature may end in a role, `: <role>`, saying what the construct is to a
 * structural editor (the notes forest's page editor builds its content schema from
 * these):
 *
 *   %! sig \proof(body: content) : block @inline @block
 *   %! sig \cols(body: content) : block col{2}
 *   %! sig \col(body: content) : item @block -cols -cols-ratio
 *   %! sig \texfig(body: opaque) : block
 *
 * The first word is how it flows: `block`, `inline`, `item` (a child that only sits
 * in its own container, as a list item or a table cell does) or `fixture` (stays
 * where it is written). Each word after it is something it may contain: `@inline`,
 * `@block` or `@any`, a construct by name (`tr`), a construct exactly N times
 * (`col{2}`, which also says it holds nothing else), or `-name` for a construct
 * that may not go inside even where the rest would allow it. With nothing listed it
 * is opaque: its inside is never opened. A block or item moves; `fixed` after the
 * list says it does not. Inline constructs and fixtures never move.
 *
 * The notes forest's build validates construct options against these signatures,
 * and the editors use them for completion, hover and diagnostics; this module is
 * the one parser all of them import.
 */
export type ParamKind = {
    readonly tag: 'enum';
    readonly values: readonly string[];
} | {
    readonly tag: 'number';
} | {
    readonly tag: 'content';
} | {
    readonly tag: 'opaque';
} | {
    readonly tag: 'dynamic';
    readonly source: string;
} | {
    readonly tag: 'flags';
    readonly fields: readonly FlagField[];
};
export interface FlagField {
    readonly name: string;
    readonly optional: boolean;
    readonly kind: ParamKind;
}
export interface Param {
    readonly name: string;
    readonly optional: boolean;
    readonly kind: ParamKind;
}
export type Flow = 'block' | 'inline' | 'item' | 'fixture';
/** What a construct is to a structural editor: how it flows, what it may hold, whether it moves. */
export interface Role {
    readonly flow: Flow;
    /** Constructs and classes (`@inline`, `@block`, `@any`) it may contain; null when opaque. */
    readonly contains: readonly string[] | null;
    /** Constructs it holds an exact number of (`col{2}`), and then nothing else. */
    readonly exactly?: Readonly<Record<string, number>>;
    /** Constructs that may not go inside it, though `contains` would allow them. */
    readonly excludes?: readonly string[];
    readonly movable: boolean;
}
export interface Sig {
    readonly command: string;
    readonly params: readonly Param[];
    /** Its role, when the signature ends in `: <role>`. */
    readonly role?: Role;
}
export interface SigDiagnostic {
    readonly construct: string;
    readonly param: string;
    readonly message: string;
}
/** Parse the words after a signature's `:`; throws on a word it does not know. */
export declare function parseRole(raw: string): Role;
/** Parse a single `%! sig …` line, or null if the line isn't a signature. */
export declare function parseSigLine(line: string): Sig | null;
/** Collect every `%! sig` in a `.tree` source, keyed by command (with backslash). */
export declare function parseMacroSigs(source: string): Map<string, Sig>;
/** The flag fields of a `flags{…}` param of `sig` named `param`, else undefined. */
export declare function flagsOf(sig: Sig, param: string): readonly FlagField[] | undefined;
/** Validate a whitespace-separated flag string against a `flags{…}` schema. */
export declare function validateFlags(fields: readonly FlagField[], raw: string, construct?: string): {
    value: Record<string, string>;
    diagnostics: SigDiagnostic[];
};
