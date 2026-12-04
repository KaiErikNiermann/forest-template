/**
 * Markdown in hover docs (JSDoc, rustdoc, docstrings) as HAST for the popups;
 * the rich renderer passes the text through raw by default.
 */

import type { ElementContent } from "hast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toHast } from "mdast-util-to-hast";
import { gfm } from "micromark-extension-gfm";

const toContent = (markdown: string): ElementContent[] => {
  const tree = toHast(fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }));
  return tree.type === "root" ? (tree.children as ElementContent[]) : [tree as ElementContent];
};

export const renderMarkdown = (markdown: string): ElementContent[] => toContent(markdown);

/** The inline form: the single paragraph markdown puts around a line is unwrapped. */
export const renderMarkdownInline = (markdown: string): ElementContent[] => {
  const content = toContent(markdown);
  const [only] = content;
  return content.length === 1 && only?.type === "element" && only.tagName === "p" ? only.children : content;
};
