/**
 * math-layout-probe — the in-page half of the `math-layout` build stage.
 *
 * Forester emits math as literal `\(…\)` and the browser runs KaTeX at load
 * time, so a formula's *width* does not exist until a real layout engine has
 * run. Neither `katex-check` (which renders in Node, without layout) nor any
 * amount of source inspection can see the two defects this finds:
 *
 *   - overflow  a display block wider than its column. The theme lets it
 *               scroll, so the page is not broken — the reader just has to
 *               drag sideways to finish the equation.
 *   - wrap      an inline formula broken across two line boxes. KaTeX does
 *               this deliberately at top-level relations, and the result is
 *               legal but reads badly: half an equation ends one line and the
 *               rest starts the next, with prose in between.
 *
 * Both are cosmetic, which is exactly why nothing else catches them.
 *
 * This file is browser code (see scripts/dev/tsconfig.json). The stage compiles
 * it with esbuild and evaluates the bundle in the page, then calls the global
 * it installs.
 */

import type { MathLayoutFinding } from "../build/math-layout/types";

export type { MathLayoutFinding } from "../build/math-layout/types";

declare global {
  interface Window {
    __mathLayoutProbe?: (allowed: readonly string[]) => Promise<readonly MathLayoutFinding[]>;
  }
}

/**
 * Sub-pixel slack. Fractional layout rounding routinely leaves scrollWidth a
 * hair above clientWidth on boxes that are visually flush; anything under this
 * is noise, not an overflow a reader could see.
 */
const OVERFLOW_TOLERANCE_PX = 2;

/** Poll interval and ceiling for "has KaTeX finished?". */
const SETTLE_INTERVAL_MS = 50;
const SETTLE_TIMEOUT_MS = 15_000;

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });

/**
 * Wait until the page is actually measurable.
 *
 * Two separate hazards. Fonts: KaTeX's widths come from its own woff2 faces, so
 * measuring before `document.fonts.ready` measures a fallback font and reports
 * overflows that do not exist. Rendering: auto-render walks the DOM
 * asynchronously, so the formula count climbs for a while after `load` — wait
 * for it to hold still rather than guessing a delay.
 */
async function settled(): Promise<void> {
  await document.fonts.ready;
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let previous = -1;
  let stableRounds = 0;
  while (Date.now() < deadline) {
    const count = document.querySelectorAll(".katex").length;
    stableRounds = count === previous ? stableRounds + 1 : 0;
    if (stableRounds >= 2) return;
    previous = count;
    await sleep(SETTLE_INTERVAL_MS);
  }
}

/** KaTeX stores the source it rendered from; prefer it to the glyph soup. */
function texOf(node: Element): string {
  const annotation = node.querySelector('annotation[encoding="application/x-tex"]');
  const source = annotation?.textContent ?? node.textContent ?? "";
  return source.replaceAll(/\s+/g, " ").trim();
}

/**
 * The address a reader would see next to this formula.
 *
 * Forester renders every subtree as a `<section>` whose header carries an
 * `a.slug` link to its own address, and headers precede content — so the first
 * slug inside the nearest enclosing section is that section's own.
 */
function sectionOf(node: Element): string {
  const section = node.closest("section");
  const slug = section?.querySelector("a.slug")?.textContent?.trim();
  const address = slug?.replaceAll(/^\[|\]$/g, "");
  if (address) return address;
  // Same last-segment idiom as server.ts, and ES2022-safe (no Array#findLast).
  return /([^/]+)\/*$/.exec(globalThis.location.pathname)?.[1] ?? "?";
}

/**
 * Whether this formula is on screen at all.
 *
 * Forester renders every subtree as `<details>`, and a page that transcludes
 * with `\put\transclude/expanded{false}` — the landing page does — leaves them
 * closed. Inside a closed `<details>` the content is `display: none`, so
 * `clientWidth` collapses to a few pixels and every formula in it looks like a
 * catastrophic overflow. Measuring hidden boxes is measuring nothing; skip them.
 */
function visible(node: HTMLElement): boolean {
  if (node.closest("details:not([open])")) return false;
  return node.getClientRects().length > 0;
}

/**
 * How far a display block exceeds its column.
 *
 * Measured two ways because the answer depends on CSS that is not this file's
 * business: with `overflow-x: auto` the excess shows up as `scrollWidth`, and
 * with visible overflow it shows up only as a bounding box wider than the
 * wrapper's. Take whichever is larger and the check survives a theme change.
 */
function overflowOf(wrapper: HTMLElement): { overflowPx: number; columnPx: number } {
  const inner = wrapper.querySelector<HTMLElement>(".katex") ?? wrapper;
  const columnPx = wrapper.clientWidth || inner.clientWidth;
  const scrolled = Math.max(
    wrapper.scrollWidth - wrapper.clientWidth,
    inner.scrollWidth - inner.clientWidth,
  );
  const bled = inner.getBoundingClientRect().width - wrapper.getBoundingClientRect().width;
  return { overflowPx: Math.round(Math.max(scrolled, bled)), columnPx };
}

/**
 * Width of the line box the inline formula was laid out in — the budget it
 * blew. Not `offsetParent`, which skips to the nearest *positioned* ancestor
 * and so reports the width of the whole page for math inside an ordinary
 * paragraph; the containing block is the nearest ancestor that is not inline.
 */
function lineWidthOf(node: HTMLElement): number {
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (globalThis.getComputedStyle(el).display !== "inline") return el.clientWidth;
  }
  return Math.round(node.getBoundingClientRect().width);
}

/**
 * `allowed` is the set of subtree addresses written in the same tree file as
 * this page. Everything else on the page arrived by transclusion and is judged
 * on its own page instead — filtering here rather than in the caller keeps the
 * expensive part (`getClientRects` per formula) off the transclusion-heavy
 * pages, where the same math can appear thousands of times.
 */
function collect(allowed: ReadonlySet<string>): readonly MathLayoutFinding[] {
  const findings: MathLayoutFinding[] = [];

  for (const wrapper of document.querySelectorAll<HTMLElement>(".katex-display")) {
    const section = sectionOf(wrapper);
    if (!allowed.has(section.toLowerCase()) || !visible(wrapper)) continue;
    const { overflowPx, columnPx } = overflowOf(wrapper);
    if (columnPx <= 0 || overflowPx <= OVERFLOW_TOLERANCE_PX) continue;
    findings.push({ kind: "overflow", tex: texOf(wrapper), section, overflowPx, lines: 1, columnPx });
  }

  for (const node of document.querySelectorAll<HTMLElement>(".katex")) {
    // A display formula is *supposed* to occupy its own line; only inline math
    // breaking mid-formula is a defect.
    if (node.closest(".katex-display")) continue;
    const section = sectionOf(node);
    if (!allowed.has(section.toLowerCase()) || !visible(node)) continue;
    const lines = node.getClientRects().length;
    if (lines <= 1) continue;
    findings.push({
      kind: "wrap",
      tex: texOf(node),
      section,
      overflowPx: 0,
      lines,
      columnPx: lineWidthOf(node),
    });
  }

  return findings;
}

window.__mathLayoutProbe = async (
  allowed: readonly string[],
): Promise<readonly MathLayoutFinding[]> => {
  await settled();
  // Forester compares addresses case-insensitively (URI_util.ml), and the two
  // sides disagree in practice: the caller's index is folded, while a slug in
  // the page reads `[00JF]` exactly as written. Fold here or every uppercase
  // address in the forest silently drops out of scope.
  return collect(new Set(allowed.map((address) => address.toLowerCase())));
};
