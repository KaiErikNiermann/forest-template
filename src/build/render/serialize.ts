/**
 * serialize.ts — hast → HTML string, with a leading `<!doctype html>`.
 *
 * `hast-util-to-html` gives spec-correct HTML5 serialization (void elements,
 * minimal entity escaping, raw script/style text) — the same serializer family
 * (parse5/hast) we validated against in Rec 1.
 */
import { toHtml, type Options } from "hast-util-to-html";
import type { ElementContent, Root } from "hast";

/**
 * How every rendered node is written. Formulas arrive as finished HTML
 * (math.ts) in raw nodes, which `toHtml` escapes into visible text unless
 * `allowDangerousHtml` is set, so each serializer of rendered nodes uses these.
 */
export const HTML_OPTIONS: Options = {
  // forester output is HTML, not XHTML; keep void elements + bare booleans.
  closeSelfClosing: false,
  tightSelfClosing: false,
  allowDangerousHtml: true,
};

export const serialize = (html: ElementContent): string => {
  const root: Root = { type: "root", children: [{ type: "doctype" }, html] };
  return toHtml(root, HTML_OPTIONS);
};
