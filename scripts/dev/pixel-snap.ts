// Vendored from the principled-design skill's assets/pixel-snap/pixel-snap.ts (2026-11-27); edit there and copy back.
// Pixel snapping: thin things land on whole device pixels, so equal things paint equal.
//
// A 1-2 CSS px line, rule, tick, border-like bar or small mark at a fractional *device* position
// (any position at DPR 1.25 / 1.5 / 1.75, or a fractional layout position at any DPR) is
// antialiased across a varying number of device pixels: rules that should match paint 2 solid
// columns here and 3 there, or 1 solid plus 2 faint. Nothing in CSS fixes this; the browser
// snaps each box edge on its own. This module, per element:
//
//   1. sets its thickness to a whole number of device pixels:
//        size_css = max(1, round(target_css * r)) / r          (r = devicePixelRatio)
//   2. offsets it by its sub-pixel remainder so its start edge lands on a device pixel:
//        delta = (round(x * r) - x * r) / r                      (x = its start edge, CSS px)
//      With both edges on whole device pixels, every element paints the same solid columns
//      and none partly inked.
//
// The offset is a LAYOUT offset, never a transform: a `translate` moves the box into a
// separately rasterised, antialiased layer and measured worse than no snapping in Chromium.
//   - static or relative elements with no inset of their own: `position: relative` +
//     `left` / `top` (does not move siblings);
//   - absolute or fixed elements: a margin (does not move siblings either).
// In-flow elements that already carry their own `left`/`top` are skipped (with a console
// warning) rather than overridden.
//
// Reads and writes are batched (reset all, read all, write all): one layout per pass. It
// re-snaps on resize of the observed boxes, on a DPR change (zoom, another monitor) and once
// fonts load.
//
//   const snap = attachPixelSnap({ selector: ".rule", axis: "x", inline: 1.5 });
//   snap.update();   // after you change the DOM yourself
//   snap.detach();   // removes listeners and all inline styles it set
//
// SVG bars are a separate path: `snapSvgBars(elements)` rewrites `<rect>`s, and `<path>`s made
// only of axis-aligned rectangle subpaths ("M x,y l w,0 l 0,h l -w,0 Z", the shape charts use for
// day-by-day bars) so they land on device pixels: a bar that touches a neighbour (a band built
// from adjacent bars) has each edge rounded on its own, so the band keeps no gaps; an isolated
// bar (a line) keeps its start on the grid and takes the median isolated width in whole device
// pixels, so equal lines paint equal. It maps through the element's
// screen CTM (scales and translations only), so bars inside scaled groups work. Call it after
// the SVG is laid out at its final size, and again when that size or the ratio changes.
//
// Validated with ../../scripts/pixel-snap/lab.mjs (Firefox, DPR 1 / 1.25 / 1.5 / 2: every
// snapped rule painted the same whole number of device columns, none partly inked; a plain
// 2px rule painted 2 or 3 columns at 1.25). Lifted from weatherspark-compact's chart-key rules
// (2026-11-25).

export type SnapAxis = "x" | "y" | "both";

export interface PixelSnapOptions {
  /** The elements to snap: a selector (re-queried on every pass, so new matches are picked
   * up) or a fixed list. */
  readonly selector?: string;
  readonly elements?: readonly HTMLElement[];
  /** Where `selector` is queried. Default: document. */
  readonly root?: ParentNode;
  /** Which start edge to snap: x (vertical rules), y (horizontal rules) or both. */
  readonly axis?: SnapAxis;
  /** Target width / height in CSS px, rounded to whole device pixels. Omit to keep the
   * element's own size (then only its position is snapped; a fractional size still blurs
   * its far edge). */
  readonly inline?: number;
  readonly block?: number;
  /** Boxes whose resizing moves the elements (default: each element's parent). */
  readonly observe?: readonly Element[];
}

export interface PixelSnap {
  /** Snap again now (batched to the next frame). */
  update(): void;
  /** Stop observing and remove every inline style this module set. */
  detach(): void;
}

/** Inline properties this module may set, so detach can clear exactly those. */
const OWNED = ["inline-size", "block-size", "position", "left", "top", "margin-left", "margin-top"] as const;

/** $\max(1, \operatorname{round}(t\,r)) / r$: a CSS length that is a whole number of device px. */
export function deviceLength(targetCss: number, ratio: number): number {
  return Math.max(1, Math.round(targetCss * ratio)) / ratio;
}

/** $(\operatorname{round}(x\,r) - x\,r) / r$: the CSS offset that puts `x` on a device pixel. */
export function deviceRemainder(xCss: number, ratio: number): number {
  const x = xCss * ratio;
  return (Math.round(x) - x) / ratio;
}

type Mover = "relative" | "margin" | "skip";

const NO_OFFSET = new Set(["0px", "auto"]);

/** How to move an element by a sub-pixel amount without moving its siblings. Read after this
 * module's own offsets are cleared, so any offset still computed is the element's own. */
function moverOf(cs: CSSStyleDeclaration): Mover {
  if (cs.position === "absolute" || cs.position === "fixed") return "margin";
  if (cs.position === "sticky") return "skip";
  const ownOffset = cs.position === "relative" && (!NO_OFFSET.has(cs.left) || !NO_OFFSET.has(cs.top));
  return ownOffset ? "skip" : "relative";
}

/** Write: the thickness in whole device pixels, and none of this module's old offsets. */
function resetAndSize(el: HTMLElement, opts: PixelSnapOptions, r: number): void {
  if (opts.inline !== undefined) el.style.inlineSize = `${String(deviceLength(opts.inline, r))}px`;
  if (opts.block !== undefined) el.style.blockSize = `${String(deviceLength(opts.block, r))}px`;
  for (const p of ["left", "top", "margin-left", "margin-top"] as const) el.style.removeProperty(p);
}

interface Step {
  readonly el: HTMLElement;
  readonly mover: Mover;
  /** CSS px to move by on each axis (0 when that axis is not snapped or already on the grid). */
  readonly x: number;
  readonly y: number;
  /** The element's own margins, which a margin offset adds to. */
  readonly marginLeft: string;
  readonly marginTop: string;
}

/** Read: where the element lands now, and the offset that puts its start edge on the grid. */
function planOf(el: HTMLElement, r: number, snapX: boolean, snapY: boolean): Step {
  const cs = getComputedStyle(el);
  const box = el.getBoundingClientRect();
  const dx = deviceRemainder(box.left, r);
  const dy = deviceRemainder(box.top, r);
  return {
    el,
    mover: moverOf(cs),
    x: snapX && Math.abs(dx) > 1e-4 ? dx : 0,
    y: snapY && Math.abs(dy) > 1e-4 ? dy : 0,
    marginLeft: cs.marginLeft,
    marginTop: cs.marginTop,
  };
}

/** Write: the offset, as a margin (absolute/fixed) or a relative left/top. */
function applyOffset({ el, mover, x, y, marginLeft, marginTop }: Step): void {
  if (mover === "margin") {
    if (x) el.style.marginLeft = `calc(${marginLeft} + ${String(x)}px)`;
    if (y) el.style.marginTop = `calc(${marginTop} + ${String(y)}px)`;
    return;
  }
  if (!x && !y) return;
  if (el.style.position === "" && getComputedStyle(el).position === "static") el.style.position = "relative";
  if (x) el.style.left = `${String(x)}px`;
  if (y) el.style.top = `${String(y)}px`;
}

export function attachPixelSnap(opts: PixelSnapOptions): PixelSnap {
  const axis: SnapAxis = opts.axis ?? "x";
  const snapX = axis !== "y";
  const snapY = axis !== "x";
  const touched = new Set<HTMLElement>();
  const warned = new WeakSet<HTMLElement>();

  const targets = (): HTMLElement[] =>
    opts.elements ? [...opts.elements] : [...(opts.root ?? document).querySelectorAll<HTMLElement>(opts.selector ?? "")];

  // One pass: write sizes and clear old offsets, read every position, write every offset.
  const pass = (): void => {
    const r = window.devicePixelRatio || 1;
    const els = targets().filter((el) => el.isConnected);
    for (const el of els) {
      touched.add(el);
      resetAndSize(el, opts, r);
    }
    const plan = els.map((el) => planOf(el, r, snapX, snapY));
    for (const step of plan) {
      if (step.mover !== "skip") applyOffset(step);
      else if (!warned.has(step.el) && (step.x !== 0 || step.y !== 0)) {
        warned.add(step.el);
        console.warn("pixel-snap: skipped an element with its own left/top or sticky position", step.el);
      }
    }
  };

  let frame = 0;
  const update = (): void => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      pass();
    });
  };

  const resize = new ResizeObserver(update);
  const observed = opts.observe ?? [...new Set(targets().map((el) => el.parentElement).filter((p): p is HTMLElement => p !== null))];
  for (const el of observed) resize.observe(el);

  // A media query on the current ratio fires once when it stops matching; re-arm each time.
  let ratioQuery: MediaQueryList | null = null;
  const onRatio = (): void => {
    update();
    armRatio();
  };
  const armRatio = (): void => {
    ratioQuery?.removeEventListener("change", onRatio);
    ratioQuery = matchMedia(`(resolution: ${String(window.devicePixelRatio)}dppx)`);
    ratioQuery.addEventListener("change", onRatio, { once: true });
  };
  armRatio();
  void document.fonts.ready.then(update);
  update();

  return {
    update,
    detach(): void {
      cancelAnimationFrame(frame);
      resize.disconnect();
      ratioQuery?.removeEventListener("change", onRatio);
      for (const el of touched) for (const p of OWNED) el.style.removeProperty(p);
      touched.clear();
    },
  };
}

// ---------------------------------------------------------------- SVG bars

interface Bar {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A path's tokens: command letters and numbers. */
const TOKEN = /[a-z]|-?[\d.]+(?:e-?\d+)?/giu;

/**
 * One rectangle subpath in relative moves, "M x,y l w,0 l 0,h l -w,0 Z", as its numbers, or
 * null for any other shape.
 */
function rectOf(tokens: readonly string[]): Bar | null {
  const shape = tokens.map((t) => (/[a-z]/iu.test(t) ? t.toLowerCase() : "#")).join("");
  if (shape !== "m##l##l##l##z") return null;
  const [x, y, w, zero1, zero2, h, back, zero3] = tokens.filter((t) => !/[a-z]/iu.test(t)).map(Number);
  if (x === undefined || y === undefined || w === undefined || h === undefined) return null;
  return zero1 === 0 && zero2 === 0 && zero3 === 0 && back === -w ? { x, y, w, h } : null;
}

/** The rectangles of a path made only of rectangle subpaths, or null for any other path. */
function barsOfPath(d: string): Bar[] | null {
  const bars: Bar[] = [];
  for (const part of d.split(/(?=[Mm])/u)) {
    const tokens = part.match(TOKEN) ?? [];
    if (tokens.length === 0) continue;
    const bar = rectOf(tokens);
    if (!bar) return null;
    bars.push(bar);
  }
  return bars;
}

function num(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

function pathOf(bars: readonly Bar[]): string {
  return bars.map((b) => `M${num(b.x)},${num(b.y)}l${num(b.w)},0l0,${num(b.h)}l${num(-b.w)},0Z`).join("");
}

export interface SvgBarSnapOptions {
  /** Snap the bars' x edges (vertical bars, the default), or their y edges. */
  readonly axis?: "x" | "y";
  /** Give every bar of one element the same width (the median). Default true. */
  readonly uniform?: boolean;
}

/** The element's bars, from the site's own geometry (kept in data-snap-d for paths). */
function barsOf(el: SVGGraphicsElement): Bar[] | null {
  return el instanceof SVGRectElement
    ? [{ x: el.x.baseVal.value, y: el.y.baseVal.value, w: el.width.baseVal.value, h: el.height.baseVal.value }]
    : barsOfPath(el.dataset["snapD"] ?? el.getAttribute("d") ?? "");
}

/** Screen mapping on one axis: CSS px = scale * local + shift. */
interface Axis {
  readonly vertical: boolean;
  readonly scale: number;
  readonly shift: number;
  readonly ratio: number;
}

/** Device-pixel position of a local coordinate on the snapped axis. */
function devAt(v: number, ax: Axis): number {
  return (v * ax.scale + ax.shift) * ax.ratio;
}

/** The local coordinate of a device-pixel position on the snapped axis. */
function localAt(dev: number, ax: Axis): number {
  return (dev / ax.ratio - ax.shift) / ax.scale;
}

/**
 * Start and end of every bar, keyed to 1/1000 local unit, so a bar that ends where another
 * starts (a band built from day-wide bars) can be found.
 */
function edgeKey(v: number): number {
  return Math.round(v * 1000);
}

function edgeKeys(bars: readonly Bar[], vertical: boolean): { starts: Set<number>; ends: Set<number> } {
  const key = edgeKey;
  return {
    starts: new Set(bars.map((b) => key(vertical ? b.x : b.y))),
    ends: new Set(bars.map((b) => key(vertical ? b.x + b.w : b.y + b.h))),
  };
}

/**
 * Snap bars on one axis. A bar that touches a neighbour (part of a band of adjacent bars) has
 * each edge rounded to the device grid on its own, so shared edges stay shared and the band
 * keeps no gaps. An isolated bar (a line) keeps its start on the grid and takes the median
 * isolated thickness in whole device px, so equal lines paint equal.
 */
function snapBars(bars: readonly Bar[], ax: Axis, uniform: boolean): Bar[] {
  const { starts, ends } = edgeKeys(bars, ax.vertical);
  const key = edgeKey;
  const start = (b: Bar): number => (ax.vertical ? b.x : b.y);
  const size = (b: Bar): number => (ax.vertical ? b.w : b.h);
  const tiled = (b: Bar): boolean => ends.has(key(start(b))) || starts.has(key(start(b) + size(b)));
  const thick = (b: Bar): number => Math.abs(size(b) * ax.scale * ax.ratio);
  const lone = bars.filter((b) => !tiled(b)).map(thick).sort((p, q) => p - q); // a fresh array: sorted in place (toSorted is ES2023, past this project's lib)
  const median = lone[Math.floor(lone.length / 2)] ?? 1;
  return bars.map((b) => {
    const from = Math.round(devAt(start(b), ax));
    const lineWidth = Math.max(1, Math.round(uniform ? median : thick(b)));
    const to = tiled(b) ? Math.round(devAt(start(b) + size(b), ax)) : from + lineWidth;
    const s0 = localAt(from, ax);
    const s1 = localAt(Math.max(to, from + 1), ax);
    return ax.vertical ? { ...b, x: Math.min(s0, s1), w: Math.abs(s1 - s0) } : { ...b, y: Math.min(s0, s1), h: Math.abs(s1 - s0) };
  });
}

function writeBars(el: SVGGraphicsElement, bars: readonly Bar[]): void {
  if (el instanceof SVGRectElement) {
    const [b] = bars;
    if (!b) return;
    el.setAttribute("x", num(b.x));
    el.setAttribute("y", num(b.y));
    el.setAttribute("width", num(b.w));
    el.setAttribute("height", num(b.h));
    return;
  }
  // Keep the site's path, so a later pass (new size or ratio) starts from it.
  el.dataset["snapD"] ??= el.getAttribute("d") ?? "";
  el.setAttribute("d", pathOf(bars));
}

/**
 * Bars on whole device pixels: each bar's start edge on a device pixel and its thickness
 * $\max(1, \operatorname{round}(\tilde w\,s\,r)) / (s\,r)$ local units, where $s$ is the
 * element's screen scale on that axis, $r$ the device pixel ratio and $\tilde w$ the median
 * (or the bar's own) width. Elements that are neither a `<rect>` nor a path of rectangle
 * subpaths, or that are rotated or skewed, are left alone.
 */
export function snapSvgBars(elements: Iterable<SVGGraphicsElement>, opts: SvgBarSnapOptions = {}): void {
  const vertical = (opts.axis ?? "x") === "x";
  for (const el of elements) {
    const m = el.getScreenCTM();
    if (!m || m.b !== 0 || m.c !== 0) continue;
    const ax: Axis = { vertical, scale: vertical ? m.a : m.d, shift: vertical ? m.e : m.f, ratio: window.devicePixelRatio || 1 };
    const bars = ax.scale === 0 ? null : barsOf(el);
    if (bars && bars.length > 0) writeBars(el, snapBars(bars, ax, opts.uniform !== false));
  }
}
