/**
 * metadata.ts — ports metadata.xsl + the `f:frontmatter` header from tree.xsl:
 * the `<header>` (taxon-numbered `<h1>` with the title, then a caption of the date, the
 * address and the graph + source buttons) and the `.metadata` list (authors and the
 * rendered `f:meta` entries).
 */
import { h } from "hastscript";
import type { Element, ElementContent } from "hast";
import type { FrMeta, FrTree, Frontmatter } from "./ast";
import type { RenderContext } from "./context";
import { renderContent } from "./content";
import { taxonWithNumber } from "./numbering";
import { shareButton, sourceButton } from "./shell";

const NBSP = "\u00A0";
const text = (value: string): ElementContent => ({ type: "text", value });
const space = (): ElementContent => text(" ");

const MONTHS: Readonly<Record<string, string>> = {
  "1": "January", "2": "February", "3": "March", "4": "April",
  "5": "May", "6": "June", "7": "July", "8": "August",
  "9": "September", "10": "October", "11": "November", "12": "December",
};

const metaByName = (fm: Frontmatter, name: string): FrMeta | undefined =>
  fm.metas.find((m) => m.name === name);

// --- date -------------------------------------------------------------------

const dateInner = (date: NonNullable<Frontmatter["date"]>): ElementContent[] => {
  const out: ElementContent[] = [];
  if (date.month) out.push(text(MONTHS[date.month] ?? date.month));
  if (date.day) out.push(text(`${NBSP}${date.day}`));
  if (date.month) out.push(text(`,${NBSP}`));
  if (date.year) out.push(text(date.year));
  return out;
};

/** The date, for the caption under the title: first, so the address and its buttons end the line. */
const renderDate = (date: Frontmatter["date"]): ElementContent[] => {
  if (!date) return [];
  const inner = dateInner(date);
  return [
    h("span", { class: "header-date" }, date.href
      ? [h("a", { class: "link local", href: date.href }, inner)]
      : inner),
  ];
};

// --- authors ----------------------------------------------------------------

const join = (items: readonly ElementContent[][], sep: string): ElementContent[] =>
  items.flatMap((item, i) => (i < items.length - 1 ? [...item, text(sep)] : item));

const renderAuthors = (fm: Frontmatter, ctx: RenderContext): ElementContent[] => {
  if (fm.authors.length === 0 && fm.contributors.length === 0) return [];
  const authors = join(fm.authors.map((a) => renderContent(a, ctx)), ", ");
  const inner: ElementContent[] = [...authors];
  if (fm.contributors.length > 0) {
    inner.push(text(" with contributions from "), ...join(fm.contributors.map((c) => renderContent(c, ctx)), ", "));
  }
  return [h("li", { class: "meta-item" }, [h("address", { class: "author" }, inner)])];
};

// --- meta entries -----------------------------------------------------------

const metaItem = (children: ElementContent[]): Element => h("li", { class: "meta-item" }, children);

const renderOneMeta = (name: string, m: FrMeta, ctx: RenderContext): Element => {
  switch (name) {
    case "doi": {
      return metaItem([h("a", { class: "doi link", href: `https://www.doi.org/${m.value}` }, [text(m.value)])]);
    }
    case "orcid": {
      return metaItem([h("a", { class: "orcid", href: `https://orcid.org/${m.value}` }, [text(m.value)])]);
    }
    case "external": {
      return metaItem([h("a", { class: "link external", href: m.value }, [text(m.value)])]);
    }
    case "slides": {
      return metaItem([h("a", { class: "link external", href: m.value }, [text("Slides")])]);
    }
    case "video": {
      return metaItem([h("a", { class: "link external", href: m.value }, [text("Video")])]);
    }
    default: { // venue | position | institution | source
      return metaItem(renderContent(m.children, ctx));
    }
  }
};

// `apply-templates select="f:meta[@name='X']"` matches *all* such metas.
const renderMeta = (fm: Frontmatter, name: string, ctx: RenderContext): ElementContent[] =>
  fm.metas.filter((m) => m.name === name).map((m) => renderOneMeta(name, m, ctx));

/** `f:meta[@name='bibtex']` → `<pre>` (rendered in the section body, not the list). */
export const renderBibtex = (fm: Frontmatter): Element[] => {
  const m = metaByName(fm, "bibtex");
  return m ? [h("pre", [text(m.value)])] : [];
};

// --- header -----------------------------------------------------------------

const slugOrSpace = (fm: Frontmatter): ElementContent[] => {
  if (fm.displayUri === undefined) return [];
  if (fm.route) {
    return [h("a", { class: "slug", href: fm.route }, [text(`[${fm.displayUri}]`)])];
  }
  return [text(" ")];
};

export const renderFrontmatterHeader = (tree: FrTree, ctx: RenderContext): Element => {
  const fm = tree.frontmatter;

  // The address and its buttons are a caption on a line of their own under the title (the user's call,
  // 2026-12-01): on a phone they wrapped onto the title's last line and pushed it around.
  // The date leads it (the user's call, 2026-12-01): not after the buttons, where the source button,
  // hung off their end and shown on hover, would cover it.
  const caption: ElementContent[] = [...renderDate(fm.date), ...slugOrSpace(fm)];
  if (fm.displayUri !== undefined && fm.route) {
    // Same gate as the slug: an anonymous \subtree{…} claims no address, so
    // there is nothing for the graph view or the source map to look up.
    caption.push(
      space(),
      h("span", { class: "header-actions" }, [
        shareButton(ctx.baseUrl, fm.displayUri),
        sourceButton(fm.displayUri),
      ]),
    );
  }
  const h1: ElementContent[] = [
    h("span", { class: "taxon" }, [text(taxonWithNumber(tree, ctx.index, { suffix: `.${NBSP}` }))]),
    ...renderContent(fm.title, ctx),
    space(),
    ...(caption.some((n) => n.type === "element") ? [h("span", { class: "header-caption" }, caption)] : []),
  ];

  const authorsEnabled = metaByName(fm, "author")?.value !== "false";
  const list: ElementContent[] = [
    ...(authorsEnabled ? renderAuthors(fm, ctx) : []),
    ...renderMeta(fm, "position", ctx),
    ...renderMeta(fm, "institution", ctx),
    ...renderMeta(fm, "venue", ctx),
    ...renderMeta(fm, "source", ctx),
    ...renderMeta(fm, "doi", ctx),
    ...renderMeta(fm, "orcid", ctx),
    ...renderMeta(fm, "external", ctx),
    ...renderMeta(fm, "slides", ctx),
    ...renderMeta(fm, "video", ctx),
  ];

  return h("header", [
    h("h1", h1),
    h("div", { class: "metadata" }, [h("ul", list)]),
  ]);
};
