/**
 * Lean code highlighting with the official TextMate grammars.
 *
 * The grammars are the ones the Lean 4 VS Code extension ships
 * (highlight/lean4/, see the README there): `source.lean4` plus
 * `source.lean4.markdown`, which `--`, `/-- -/` and `/-! -/` comments include
 * for the Markdown inside them. Without the second one, `--` comments are not
 * recognised at all.
 *
 * Shiki runs them in the browser. The JavaScript regex engine keeps this
 * synchronous and avoids shipping Oniguruma's WASM; on the forest's Lean blocks
 * it tokenised identically to Oniguruma (the engine VS Code uses).
 *
 * Tokens are coloured through Shiki's CSS-variables theme, which sorts scopes
 * into a few categories. Each category is emitted as the `hljs-*` class the
 * theme already colours (theme/css/features/code-syntax.css), so Lean blocks
 * use the same palette as every other language and there is one set of colour
 * rules.
 */
import {
  createCssVariablesTheme,
  createHighlighterCoreSync,
  type LanguageRegistration,
  type ThemedToken,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { LEAN_LANGUAGE_NAMES } from "./code-languages";
import leanGrammar from "../../../highlight/lean4/lean4.json";
import leanMarkdownGrammar from "../../../highlight/lean4/lean4-markdown.json";

/** Language names (from `language-…` classes) that this module highlights. */
export const LEAN_LANGUAGES: ReadonlySet<string> = new Set(LEAN_LANGUAGE_NAMES);

const THEME_NAME = "notes-css-vars";
const VAR_PREFIX = "--shiki-";

/**
 * The vendored files are TextMate grammar JSON. TypeScript infers literal types
 * for them that Shiki's rule types do not accept (a `captures` map with optional
 * keys), so they enter as a LanguageRegistration here, at this one boundary.
 */
const grammar = (json: unknown, extra: Pick<LanguageRegistration, "name"> & Partial<LanguageRegistration>): LanguageRegistration => ({
  ...(json as Omit<LanguageRegistration, "name">),
  ...extra,
});

const highlighter = createHighlighterCoreSync({
  themes: [createCssVariablesTheme({ name: THEME_NAME, variablePrefix: VAR_PREFIX, fontStyle: true })],
  langs: [
    grammar(leanMarkdownGrammar, { name: "lean4-markdown" }),
    grammar(leanGrammar, { name: "lean", aliases: ["lean4"], embeddedLangs: ["lean4-markdown"] }),
  ],
  engine: createJavaScriptRegexEngine(),
});

/** Shiki's CSS-variables categories → the hljs classes the theme styles. */
const CATEGORY_CLASS: Readonly<Record<string, string>> = {
  "token-comment": "hljs-comment",
  "token-keyword": "hljs-keyword",
  "token-string": "hljs-string",
  "token-string-expression": "hljs-string",
  "token-constant": "hljs-number",
  "token-function": "hljs-title function_",
  "token-parameter": "hljs-params",
  "token-link": "hljs-link",
};

// Shiki's FontStyle bit flags.
const ITALIC = 1;
const BOLD = 2;

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const classesOf = (token: ThemedToken): string[] => {
  const classes: string[] = [];
  const category = /^var\(--shiki-([\w-]+)\)$/.exec(token.color ?? "")?.[1];
  const cls = category === undefined ? undefined : CATEGORY_CLASS[category];
  if (cls !== undefined) classes.push(cls);
  const style = token.fontStyle ?? 0;
  if (style & ITALIC) classes.push("hljs-emphasis");
  if (style & BOLD) classes.push("hljs-strong");
  return classes;
};

/**
 * Highlight Lean source to HTML. Lines are joined with "\n" and no span crosses
 * a line break, which the line-number renderer relies on.
 */
export const highlightLean = (source: string): string => {
  const { tokens } = highlighter.codeToTokens(source, { lang: "lean", theme: THEME_NAME });
  return tokens
    .map((line) =>
      line
        .map((token) => {
          const text = escapeHtml(token.content);
          const classes = classesOf(token);
          return classes.length > 0 ? `<span class="${classes.join(" ")}">${text}</span>` : text;
        })
        .join(""),
    )
    .join("\n");
};
