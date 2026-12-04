/**
 * The one renderer: Shiki with @shikijs/twoslash's transformer, drawing the nodes of
 * any backend (see ./backend.ts) as highlighted code whose names open type popups.
 *
 * The transformer calls its twoslasher synchronously inside `codeToHtml`, and a
 * backend may need a subprocess, so the stage runs the backend first (async) and
 * hands its nodes in: the twoslasher given to the transformer is the one that
 * returns them. The renderer therefore never names a language but for highlighting.
 */

import { createTransformerFactory, rendererRich } from "@shikijs/twoslash";
import * as cheerio from "cheerio";
import { createHighlighter, type BundledLanguage, type HighlighterGeneric } from "shiki";
import type { BackendResult } from "./backend";
import { renderMarkdown, renderMarkdownInline } from "./markdown";

const THEMES = { light: "github-light", dark: "github-dark" } as const;

export interface BlockHtml {
  readonly lang: string;
  readonly result: BackendResult;
}

export interface Renderer {
  /** The `<pre class="code-block language-LANG twoslash">` for a backend's result, or a rejection when Shiki cannot draw it. */
  readonly render: (block: BlockHtml) => Promise<string>;
}

type Highlighter = HighlighterGeneric<BundledLanguage, (typeof THEMES)[keyof typeof THEMES]>;

const ensureLanguage = async (highlighter: Highlighter, lang: string): Promise<void> => {
  if (highlighter.getLoadedLanguages().includes(lang)) return;
  // Rejects for a name Shiki does not bundle, which leaves the block plain.
  await highlighter.loadLanguage(lang as BundledLanguage);
};

/** Shiki's `<pre>` as the notes' code block: the site's classes and surface, none of Shiki's inline colours. */
const asCodeBlock = (html: string, lang: string): string => {
  const $ = cheerio.load(html, null, false);
  const pre = $("pre").first();
  pre.removeAttr("style").removeAttr("tabindex").attr("class", `code-block language-${lang} twoslash`).attr("data-twoslash", lang);
  // Reachable by keyboard: each name takes the focus, and its popup (a child, so read with it) shows while it has it.
  $(".twoslash-hover").attr("tabindex", "0");
  $(".twoslash-popup-container").attr("role", "tooltip");
  return $.html();
};

export const createRenderer = async (): Promise<Renderer> => {
  const highlighter: Highlighter = await createHighlighter({ themes: [THEMES.light, THEMES.dark], langs: [] });
  return {
    render: async ({ lang, result }) => {
      await ensureLanguage(highlighter, lang);
      const transformer = createTransformerFactory(
        (code: string) => ({ code, nodes: [...result.nodes] }),
        rendererRich({
          lang,
          renderMarkdown,
          renderMarkdownInline,
          // A line under the code, not a popup over the text that follows.
          queryRendering: "line",
        }),
      )({ filter: () => true });
      const html = highlighter.codeToHtml(result.code.trimEnd(), {
        lang,
        themes: THEMES,
        defaultColor: false,
        transformers: [transformer],
      });
      return asCodeBlock(html, lang);
    },
  };
};
