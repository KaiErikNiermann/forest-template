/**
 * The arena's measurements, on screenshots of the three cells of a snippet:
 * the ink box of each (everything darker than the white page), the width and
 * height of a column against the LaTeX drawing, and a pixel difference after
 * the ink boxes are centred on one another. Pure functions on RGBA rasters, so
 * tests can feed hand-made ones; run.ts supplies real screenshots.
 */
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import type { Difference } from "./types";

export interface Raster {
  readonly width: number;
  readonly height: number;
  /** RGBA, row-major, 4 bytes a pixel. */
  readonly data: Uint8Array;
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A pixel counts as ink when it is at least this much darker than white (0-255). */
export const INK_THRESHOLD = 32;

export const decodePng = (bytes: Uint8Array): Raster => {
  const png = PNG.sync.read(Buffer.from(bytes));
  return { width: png.width, height: png.height, data: png.data };
};

const darkness = (r: Raster, i: number): number => {
  const a = (r.data[i + 3] ?? 255) / 255;
  const luminance = 0.299 * (r.data[i] ?? 255) + 0.587 * (r.data[i + 1] ?? 255) + 0.114 * (r.data[i + 2] ?? 255);
  return 255 - (a * luminance + (1 - a) * 255);
};

export const isInk = (r: Raster, x: number, y: number): boolean => darkness(r, (y * r.width + x) * 4) >= INK_THRESHOLD;

/** The smallest box holding every ink pixel, or null for an empty raster. */
export const inkBox = (r: Raster): Box | null => {
  let minX = r.width;
  let minY = r.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < r.height; y += 1) {
    for (let x = 0; x < r.width; x += 1) {
      if (!isInk(r, x, y)) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
};

/** Pixels that are ink in `r`, or in `other` too when it is given (same size). */
export const inkPixels = (r: Raster, other?: Raster): number => {
  let n = 0;
  for (let y = 0; y < r.height; y += 1) {
    for (let x = 0; x < r.width; x += 1) if (isInk(r, x, y) || (other !== undefined && isInk(other, x, y))) n += 1;
  }
  return n;
};

/** `box` of `r` placed at (`left`, `top`) on a white canvas of `width` x `height`. */
export const placed = (r: Raster, box: Box, width: number, height: number, left: number, top: number): Raster => {
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let y = 0; y < box.height; y += 1) {
    for (let x = 0; x < box.width; x += 1) {
      const from = ((box.y + y) * r.width + box.x + x) * 4;
      const to = ((top + y) * width + left + x) * 4;
      for (let c = 0; c < 4; c += 1) data[to + c] = r.data[from + c] ?? 255;
    }
  }
  return { width, height, data };
};

/** Total darkness of a raster in pixel-equivalents of solid ink: how much ink there is, weight included. */
export const inkMass = (r: Raster): number => {
  let sum = 0;
  for (let i = 0; i < r.data.length; i += 4) sum += darkness(r, i);
  return sum / 255;
};

/** How far, in device px, one raster may slide against the other to find its best fit. */
export const SLACK = 2;

/**
 * Share of the ink that differs between two rasters once their ink boxes are
 * centred on one another and the second slid up to `slack` device px each way
 * to its best fit (centring alone leaves a sub-pixel placement difference that
 * would show up as difference in every glyph). Differing pixels (pixelmatch,
 * threshold 0.1) over the pixels inked in either: identical ink gives 0, ink
 * that does not overlap at all gives 1. Null when either raster has no ink.
 */
export const diffScore = (a: Raster, b: Raster, slack = SLACK): number | null => {
  const boxA = inkBox(a);
  const boxB = inkBox(b);
  if (boxA === null || boxB === null) return null;
  const width = Math.max(boxA.width, boxB.width) + 2 * slack;
  const height = Math.max(boxA.height, boxB.height) + 2 * slack;
  const centre = (box: Box, dx: number, dy: number): Raster => placed(box === boxA ? a : b, box, width, height, Math.floor((width - box.width) / 2) + dx, Math.floor((height - box.height) / 2) + dy);
  const fixed = centre(boxA, 0, 0);
  let best = 1;
  for (let dy = -slack; dy <= slack; dy += 1) {
    for (let dx = -slack; dx <= slack; dx += 1) {
      const moved = centre(boxB, dx, dy);
      const differing = pixelmatch(fixed.data, moved.data, undefined, width, height, { threshold: 0.1 });
      best = Math.min(best, differing / Math.max(inkPixels(fixed, moved), 1));
    }
  }
  return best;
};

/** How a column differs from the reference, from the two cells' screenshots; `scale` is device pixels per CSS px. */
export const compare = (reference: Raster, other: Raster, scale: number): Difference | null => {
  const boxRef = inkBox(reference);
  const boxOther = inkBox(other);
  const diff = diffScore(reference, other);
  if (boxRef === null || boxOther === null || diff === null) return null;
  return {
    ink: { width: boxOther.width / scale, height: boxOther.height / scale },
    widthRatio: boxOther.width / boxRef.width,
    heightRatio: boxOther.height / boxRef.height,
    weightRatio: inkMass(other) / inkMass(reference),
    diff,
  };
};

/** The ink box of a screenshot in CSS px. */
export const inkSize = (r: Raster, scale: number): { width: number; height: number } | null => {
  const box = inkBox(r);
  return box === null ? null : { width: box.width / scale, height: box.height / scale };
};
