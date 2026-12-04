/**
 * The language names a `\codeblock{lang}{…}` is highlighted for, in one place.
 *
 * theme/dev/javascript-source/forester.ts registers highlight.js's grammars
 * under the `HLJS_LANGUAGE_NAMES`, keyed by this type so a name added here
 * without a grammar does not compile, and lean-highlight.ts handles
 * `LEAN_LANGUAGE_NAMES`. The dev editor's language picker
 * (src/dev/source-edit/codeblock.ts) lists `CODE_LANGUAGES`, so it offers
 * exactly what the page can highlight. Names only: no grammar is imported here,
 * which keeps the dev bundle free of them.
 */

export const HLJS_LANGUAGE_NAMES = ["javascript", "js", "typescript", "ts", "python", "py", "bash", "sh", "json", "xml", "html"] as const;
export type HljsLanguageName = (typeof HLJS_LANGUAGE_NAMES)[number];

export const LEAN_LANGUAGE_NAMES = ["lean", "lean4"] as const;

/** The language of a block that is shown plain, which the insertion palette starts a new one with. */
export const PLAIN_LANGUAGE = "text";

/** Every name the page highlights, plus plain text, in the order a picker lists them. */
export const CODE_LANGUAGES: readonly string[] = [PLAIN_LANGUAGE, ...[...HLJS_LANGUAGE_NAMES, ...LEAN_LANGUAGE_NAMES].sort()];
