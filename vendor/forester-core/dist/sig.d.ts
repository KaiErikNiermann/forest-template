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
export interface Sig {
    readonly command: string;
    readonly params: readonly Param[];
}
export interface SigDiagnostic {
    readonly construct: string;
    readonly param: string;
    readonly message: string;
}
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
