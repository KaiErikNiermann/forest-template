/**
 * Render formulas in headless Chromium under two stylesheets and report the
 * ones whose pixels differ, so a KaTeX or stylesheet change is judged by what
 * a reader sees as well as by the markup.
 *
 * Each side is a page of cells (one formula per cell, in an `article p` like the
 * published pages, a fixed width and pitch), photographed in chunks; a chunk whose screenshots
 * are byte-identical needs no further look, and only a differing chunk is
 * photographed cell by cell. Both sides load the same fonts directory.
 */
import { chromium, type Page } from "@playwright/test";
import { copyFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as path from "node:path";

export interface VisualCell {
  /** Finished KaTeX HTML for the side being photographed. */
  readonly html: string;
}

export interface VisualSide {
  readonly name: string;
  /** Absolute path of the stylesheet. */
  readonly css: string;
  /** Absolute path of the directory its relative `fonts/` urls point into. */
  readonly fonts: string;
  readonly cells: readonly VisualCell[];
}

export interface VisualDifference {
  readonly index: number;
  readonly reason: "pixels" | "size";
  readonly oldSize: string;
  readonly newSize: string;
}

const CELL_WIDTH_PX = 760;
/** Cells sit at a fixed pitch, so a taller cell cannot move the next one by a fraction of a pixel. */
const PITCH_PX = 800;
const CHUNK = 12;

const pageHtml = (side: VisualSide, from: number, to: number): string => {
  const cells = side.cells.slice(from, to).map((c, i) => `<div class="cell" id="c${from + i}" style="top:${i * PITCH_PX}px"><article><p>${c.html}</p></article></div>`);
  return `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="${path.basename(side.css)}">
<style>body{margin:0;background:#fff;color:#000}body{position:relative;block-size:${(to - from) * PITCH_PX}px}.cell{position:absolute;inset-inline-start:0;inline-size:${CELL_WIDTH_PX}px;padding:4px 0}article{margin:0}</style>
${cells.join("\n")}`;
};

interface Shot { readonly png: Buffer; readonly boxes: ReadonlyMap<number, { y: number; height: number }> }

const photograph = async (page: Page, dir: string, side: VisualSide, from: number, to: number): Promise<Shot> => {
  const file = path.join(dir, `${side.name}-${from}.html`);
  writeFileSync(file, pageHtml(side, from, to));
  await page.goto(`file://${file}`);
  await page.evaluate(() => document.fonts.ready);
  const boxes = new Map<number, { y: number; height: number }>();
  for (const [index, box] of (await page.evaluate(() =>
    [...document.querySelectorAll(".cell")].map((el): [number, { y: number; height: number }] => {
      const r = el.getBoundingClientRect();
      return [Number(el.id.slice(1)), { y: r.top + window.scrollY, height: r.height }];
    }))))
    boxes.set(index, box);
  for (const [index, box] of boxes) {
    if (box.height > PITCH_PX) throw new Error(`formula ${index} is ${box.height}px tall, over the ${PITCH_PX}px pitch`);
  }
  return { png: await page.screenshot({ fullPage: true }), boxes };
};

const cellPng = (page: Page, shot: Shot, index: number): Promise<Buffer> => {
  const box = shot.boxes.get(index)!;
  return page.screenshot({ clip: { x: 0, y: box.y, width: CELL_WIDTH_PX, height: box.height }, fullPage: true });
};

/** Cells whose rendering differs between the two sides, which hold the same formulas in the same order. */
export const compareVisually = async (before: VisualSide, after: VisualSide, outDir: string): Promise<VisualDifference[]> => {
  mkdirSync(outDir, { recursive: true });
  for (const side of [before, after]) {
    // Pages sit next to their stylesheet and fonts so the relative urls resolve.
    const dir = path.join(outDir, side.name);
    mkdirSync(dir, { recursive: true });
    copyFileSync(side.css, path.join(dir, path.basename(side.css)));
    rmSync(path.join(dir, "fonts"), { force: true });
    symlinkSync(side.fonts, path.join(dir, "fonts"));
  }
  const browser = await chromium.launch({ headless: true });
  const differences: VisualDifference[] = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: CELL_WIDTH_PX, height: 900 }, deviceScaleFactor: 2 })).newPage();
    for (let from = 0; from < before.cells.length; from += CHUNK) {
      const to = Math.min(from + CHUNK, before.cells.length);
      const a = await photograph(page, path.join(outDir, before.name), before, from, to);
      const b = await photograph(page, path.join(outDir, after.name), after, from, to);
      if (a.png.equals(b.png)) continue;
      for (let index = from; index < to; index += 1) {
        const boxA = a.boxes.get(index)!;
        const boxB = b.boxes.get(index)!;
        const size = (box: { height: number }): string => `${CELL_WIDTH_PX}x${box.height}`;
        if (boxA.height !== boxB.height) {
          differences.push({ index, reason: "size", oldSize: size(boxA), newSize: size(boxB) });
          continue;
        }
        // The shots are re-taken from the chunk page that is currently loaded for each side.
        await page.goto(`file://${path.join(outDir, before.name, `${before.name}-${from}.html`)}`);
        await page.evaluate(() => document.fonts.ready);
        const pa = await cellPng(page, a, index);
        await page.goto(`file://${path.join(outDir, after.name, `${after.name}-${from}.html`)}`);
        await page.evaluate(() => document.fonts.ready);
        const pb = await cellPng(page, b, index);
        if (!pa.equals(pb)) differences.push({ index, reason: "pixels", oldSize: size(boxA), newSize: size(boxB) });
      }
    }
  } finally {
    await browser.close();
  }
  return differences;
};
