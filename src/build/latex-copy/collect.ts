/**
 * collect.ts — every formula and figure the built pages carry a source span
 * for, once each, for the batch check. Pages repeat what they transclude, so
 * a span seen on many pages is one item.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { load } from "cheerio";
import { parseSourceSpan } from "../source-span";
import type { CopyKind } from "./copy";

export interface Item {
  readonly kind: CopyKind;
  /** `trees/0008.tree:213-256`. */
  readonly span: string;
  readonly display: boolean;
  /** A figure's resource hash (the stem of its image). */
  readonly hash?: string;
  /** One page that draws it, for the report. */
  readonly page: string;
}

const HASH_IN_SRC = /\/([0-9a-f]{32})\.svg$/;

/** The items one page's HTML holds. */
export const itemsOfPage = (html: string, page: string): readonly Item[] => {
  const $ = load(html);
  const formulas = $("span.tex-src[data-src]").toArray().map((el): Item => ({
    kind: "formula",
    span: $(el).attr("data-src") ?? "",
    display: $(el).attr("data-display") === "block",
    page,
  }));
  const figures = $("figure.tex-figure[data-src], span.tex-block[data-src]").toArray().flatMap((el): Item[] => {
    const hash = HASH_IN_SRC.exec($(el).find("img").first().attr("src") ?? "")?.[1];
    return hash === undefined ? [] : [{ kind: "figure", span: $(el).attr("data-src") ?? "", display: false, hash, page }];
  });
  return [...formulas, ...figures].filter((item) => parseSourceSpan(item.span) !== null);
};

/** Every distinct item under `output/notes/<page>/index.html`, in page then document order. */
export const collectItems = (notesDir: string): readonly Item[] => {
  const seen = new Map<string, Item>();
  const pages = readdirSync(notesDir).filter((name) => statSync(path.join(notesDir, name)).isDirectory()).sort();
  for (const page of pages) {
    let html: string;
    try {
      html = readFileSync(path.join(notesDir, page, "index.html"), "utf8");
    } catch {
      continue;
    }
    for (const item of itemsOfPage(html, page)) if (!seen.has(item.span)) seen.set(item.span, item);
  }
  return [...seen.values()];
};
