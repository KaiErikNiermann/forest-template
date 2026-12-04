/**
 * Margin round a LaTeX figure's SVG.
 *
 * forester runs dvisvgm with --exact (forest.toml), so an SVG's viewBox is the
 * ink's own box with no margin, and an `<img>` clips to its viewBox: the stem of
 * a final italic letter that leans past the box is cut. `widenSvg` grows the
 * viewBox by a margin on every side, and width and height by the same amount at
 * the drawing's own scale, so the ink keeps its size and only the box grows.
 */

/**
 * The margin, in CSS `pt` of the displayed figure. Across 711 figures the ink reached up to 1.63pt past
 * the exact box (on the right, from the last letter's stem) and 0.13pt on the other sides, so 2pt is the
 * smallest of 0.5, 1 and 2pt that holds the stem of the figure that showed the problem.
 */
export const FIGURE_MARGIN_PT = 2;

/** Marks a rewritten SVG, so a second pass leaves it alone; carries the margin it was given. */
export const MARGIN_ATTR = "data-figure-margin";

const CSS_PX_PER_UNIT: Readonly<Record<string, number>> = {
  px: 1,
  pt: 96 / 72,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
};

interface Length {
  readonly value: number;
  readonly unit: string;
}

const ROOT_TAG = /<svg\b[^>]*>/;
const ATTRIBUTE = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:'([^']*)'|"([^"]*)")/g;
const LENGTH = /^\s*([+-]?[\d.]+(?:e[+-]?\d+)?)([a-z]*)\s*$/;

const readAttributes = (tag: string): Map<string, string> => {
  const attrs = new Map<string, string>();
  for (const m of tag.matchAll(ATTRIBUTE)) attrs.set(m[1] ?? "", m[2] ?? m[3] ?? "");
  return attrs;
};

/** A length with a unit CSS knows (a bare number is px), or null for `%`, `em` and the like. */
const parseLength = (text: string | undefined): Length | null => {
  const m = text === undefined ? null : LENGTH.exec(text);
  if (m === null) return null;
  const unit = m[2] === "" ? "px" : (m[2] ?? "");
  return unit in CSS_PX_PER_UNIT ? { value: Number(m[1]), unit } : null;
};

const parseViewBox = (text: string | undefined): [number, number, number, number] | null => {
  const parts = (text ?? "").trim().split(/[\s,]+/).map(Number);
  const [x, y, w, h] = parts;
  if (parts.length !== 4 || x === undefined || y === undefined || w === undefined || h === undefined) return null;
  return parts.every(Number.isFinite) && w > 0 && h > 0 ? [x, y, w, h] : null;
};

/** Six significant decimals, trailing zeros dropped: dvisvgm itself writes six. */
const num = (n: number): string => String(Number(n.toFixed(6)));

const cssPx = (len: Length): number => len.value * (CSS_PX_PER_UNIT[len.unit] ?? 1);

/** The tag with these attributes set to the given values, appended where the tag lacks them. */
const setAttributes = (tag: string, values: Readonly<Record<string, string>>): string => {
  const seen = new Set<string>();
  const updated = tag.replaceAll(ATTRIBUTE, (whole: string, name: string) => {
    const value = values[name];
    if (value === undefined) return whole;
    seen.add(name);
    return `${name}='${value}'`;
  });
  const missing = Object.entries(values).filter(([name]) => !seen.has(name));
  return updated.replace(/>$/, `${missing.map(([name, value]) => ` ${name}='${value}'`).join("")}>`);
};

/**
 * The SVG with `marginPt` (CSS pt) added on every side, or the text unchanged
 * when it has no root viewBox, a size in a relative unit, or was widened already.
 *
 * With no width or height the viewBox user units are CSS px, so the margin is
 * `marginPt * 4/3` of them. With a width or height the drawing's scale is
 * `size / viewBox extent` and the viewBox margin is the margin divided by it.
 */
export const widenSvg = (svg: string, marginPt: number = FIGURE_MARGIN_PT): string => {
  const tag = ROOT_TAG.exec(svg)?.[0];
  if (tag === undefined || marginPt <= 0) return svg;
  const attrs = readAttributes(tag);
  const box = parseViewBox(attrs.get("viewBox"));
  if (box === null || attrs.has(MARGIN_ATTR)) return svg;
  const [x, y, w, h] = box;

  const width = parseLength(attrs.get("width"));
  const height = parseLength(attrs.get("height"));
  if ((attrs.has("width") && width === null) || (attrs.has("height") && height === null)) return svg;

  const marginPx = marginPt * CSS_PX_PER_UNIT["pt"]!;
  const scaleX = width === null ? 1 : cssPx(width) / w;
  const scaleY = height === null ? 1 : cssPx(height) / h;
  const gapX = marginPx / scaleX;
  const gapY = marginPx / scaleY;

  const values: Record<string, string> = {
    viewBox: `${num(x - gapX)} ${num(y - gapY)} ${num(w + 2 * gapX)} ${num(h + 2 * gapY)}`,
    [MARGIN_ATTR]: `${num(marginPt)}pt`,
  };
  if (width !== null) values["width"] = `${num(width.value + (2 * marginPx) / CSS_PX_PER_UNIT[width.unit]!)}${width.unit}`;
  if (height !== null) values["height"] = `${num(height.value + (2 * marginPx) / CSS_PX_PER_UNIT[height.unit]!)}${height.unit}`;
  const widened = setAttributes(tag, values);
  return svg.replace(tag, () => widened);
};

/** Whether the first bytes of an SVG already carry the margin marker for this margin. */
export const hasMargin = (head: string, marginPt: number = FIGURE_MARGIN_PT): boolean =>
  head.includes(`${MARGIN_ATTR}='${num(marginPt)}pt'`);
