/**
 * Math as HTML at build time: each formula goes through KaTeX here, with the
 * settings the browser used to apply (katex-config.ts, shared with the
 * katex-check gate), so a page paints finished math from its first frame
 * instead of the `\(…\)` source and a reflow when the client renders it.
 *
 * A formula KaTeX cannot parse renders as KaTeX's inline error (its source in
 * a `.katex-error` span, the message in its title); katex-check fails the
 * build on those, and the page counts them for its error badge.
 */
import katex from "katex";
import { fromHtml } from "hast-util-from-html";
import { toHtml } from "hast-util-to-html";
import type { ElementContent } from "hast";
import { KATEX_MACROS, katexStrict, katexTrust } from "../../../theme/dev/javascript-source/katex-config";

/**
 * Rendered formulas by display mode and TeX, as finished HTML: a page repeats
 * symbols, and an edit re-renders every page that transcludes the edited tree,
 * which repeat each other's formulas. A formula is a raw node holding that HTML,
 * so it is neither copied nor serialized again per use: handing out deep copies
 * of cached syntax trees took 44% of rendering the 32 pages an edit to 0007
 * touches (structuredClone, 3.2 of 7.2 s, 2026-11-27).
 *
 * The HTML is KaTeX's output as the page serializer writes it (parsed, then
 * serialized with serialize.ts's options), so pages are byte for byte what
 * they were when formulas were syntax trees.
 */
const cache = new Map<string, string>();

export const renderTex = (tex: string, display: boolean): ElementContent[] => {
  const key = `${display ? "D" : "I"}${tex}`;
  let html = cache.get(key);
  if (html === undefined) {
    const katexHtml = katex.renderToString(tex, {
      displayMode: display,
      // KaTeX mutates the macros object to record \def's; each call gets a fresh copy.
      macros: { ...KATEX_MACROS },
      trust: katexTrust,
      strict: katexStrict,
      throwOnError: false,
    });
    html = toHtml(fromHtml(katexHtml, { fragment: true }), { closeSelfClosing: false, tightSelfClosing: false });
    cache.set(key, html);
  }
  // hast's raw node (hast-util-raw's type, which hast-util-to-html writes as is when allowDangerousHtml is set).
  return [{ type: "raw", value: html } as unknown as ElementContent];
};
