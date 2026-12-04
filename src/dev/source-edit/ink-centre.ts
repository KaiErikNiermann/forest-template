/*
 * Centre a glyph on its ink, not on its line box. A box's centre is the
 * centre of the font's em box; a glyph sits wherever its designer put it in
 * that box (\vdots stands above the middle, around the maths axis), so a
 * centred box still shows it off-centre: 2.5 CSS px high for \vdots in
 * MathLive's suggestion list, measured from pixels.
 *
 * The ink box of each text run comes from the canvas API: measureText gives
 * the ink's extent around the baseline (actualBoundingBox*); the baseline
 * itself is found in layout, with a zero-size inline box beside the run. The
 * union over a box's runs is its
 * ink; the content is moved by the difference of the centres, rounded to whole
 * device pixels so the move itself does not blur it.
 */

const canvas = document.createElement("canvas");
const context = canvas.getContext("2d");

interface Ink { left: number; right: number; top: number; bottom: number }

/** The ink box, in viewport px, of every text run inside `el`; null when it has none. */
export const inkBox = (el: Element): Ink | null => {
  if (context === null) return null;
  let ink: Ink | null = null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    const parent = node.parentElement;
    if (text.trim() === "" || parent === null) continue;
    const style = getComputedStyle(parent);
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const m = context.measureText(text);
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    // The baseline from layout, not from font metrics (which canvas and the
    // page can resolve differently, as for MathLive's `font-family: roman`):
    // a zero-size inline box placed before the run sits on it.
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;inline-size:0;block-size:0;vertical-align:baseline";
    (node as Text).before(probe);
    const baseline = probe.getBoundingClientRect().bottom;
    probe.remove();
    const run = { left: box.left - m.actualBoundingBoxLeft, right: box.left + m.actualBoundingBoxRight, top: baseline - m.actualBoundingBoxAscent, bottom: baseline + m.actualBoundingBoxDescent };
    ink = ink === null ? run : { left: Math.min(ink.left, run.left), right: Math.max(ink.right, run.right), top: Math.min(ink.top, run.top), bottom: Math.max(ink.bottom, run.bottom) };
  }
  return ink;
};

/** Move `box`'s content so its ink is centred in `box` (sets --ink-dx and --ink-dy, which the stylesheet applies). */
export const centreInk = (box: HTMLElement): void => {
  box.style.setProperty("--ink-dx", "0px");
  box.style.setProperty("--ink-dy", "0px");
  const ink = inkBox(box);
  if (ink === null) return;
  const outer = box.getBoundingClientRect();
  const r = window.devicePixelRatio || 1;
  const snap = (v: number): number => Math.round(v * r) / r;
  box.style.setProperty("--ink-dx", `${snap(outer.left + outer.width / 2 - (ink.left + ink.right) / 2)}px`);
  box.style.setProperty("--ink-dy", `${snap(outer.top + outer.height / 2 - (ink.top + ink.bottom) / 2)}px`);
};
