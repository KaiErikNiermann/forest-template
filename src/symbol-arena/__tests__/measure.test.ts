import assert from "node:assert/strict";
import { test } from "node:test";
import { sortedEntries, ratioText } from "../order";
import { compare, diffScore, inkBox, inkPixels, placed, type Raster } from "../measure";

/** A white raster with black rectangles `[x, y, w, h]`. */
const draw = (width: number, height: number, rects: readonly (readonly [number, number, number, number])[]): Raster => {
  const data = new Uint8Array(width * height * 4).fill(255);
  for (const [rx, ry, rw, rh] of rects) {
    for (let y = ry; y < ry + rh; y += 1) {
      for (let x = rx; x < rx + rw; x += 1) data.set([0, 0, 0, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
};

test("inkBox is the tight box of the dark pixels", () => {
  assert.deepEqual(inkBox(draw(20, 20, [[3, 4, 5, 6]])), { x: 3, y: 4, width: 5, height: 6 });
});

test("a blank raster has no ink box", () => {
  assert.equal(inkBox(draw(10, 10, [])), null);
  assert.equal(diffScore(draw(10, 10, []), draw(10, 10, [[1, 1, 2, 2]])), null);
});

test("the same ink anywhere on the page scores 0", () => {
  assert.equal(diffScore(draw(30, 30, [[2, 2, 8, 3]]), draw(40, 25, [[20, 10, 8, 3]])), 0);
});

test("a bar and a bar of half the width differ by half the ink", () => {
  const score = diffScore(draw(30, 10, [[0, 0, 20, 4]]), draw(30, 10, [[0, 0, 10, 4]]));
  assert.equal(score, 0.5);
});

test("a bar and a column on the same centre share only their crossing", () => {
  const score = diffScore(draw(31, 31, [[0, 14, 31, 3]]), draw(31, 31, [[14, 0, 3, 31]]));
  assert.ok(score !== null && score > 0.9 && score < 1, `${score}`);
});

test("compare reports ink size in CSS px and ratios against the reference", () => {
  const result = compare(draw(30, 10, [[0, 0, 20, 4]]), draw(30, 10, [[0, 0, 10, 8]]), 2);
  assert.deepEqual(result?.ink, { width: 5, height: 4 });
  assert.equal(result?.widthRatio, 0.5);
  assert.equal(result?.heightRatio, 2);
});

test("a sub-pixel slide is not a difference, a thinner stroke is a lighter weight", () => {
  assert.equal(diffScore(draw(30, 12, [[4, 4, 20, 4]]), draw(30, 12, [[5, 4, 20, 4]])), 0);
  const thick = draw(30, 12, [[0, 0, 20, 4]]);
  const thin = draw(30, 12, [[0, 0, 20, 2]]);
  assert.equal(compare(thick, thin, 1)?.weightRatio, 0.5);
});

test("placed copies a box onto a white canvas", () => {
  const source = draw(10, 10, [[2, 2, 3, 3]]);
  const box = inkBox(source);
  assert.ok(box !== null);
  const canvas = placed(source, box, 8, 8, 1, 1);
  assert.equal(inkPixels(canvas), 9);
  assert.deepEqual(inkBox(canvas), { x: 1, y: 1, width: 3, height: 3 });
});

test("sortedEntries puts the largest difference first and unmeasured rows last", () => {
  const d = (diff: number) => ({ ink: { width: 1, height: 1 }, widthRatio: 1, heightRatio: 1, weightRatio: 1, diff });
  const rows = [
    { id: "none", differences: {} },
    { id: "small", differences: { editor: d(0.1), katex: d(0.9) } },
    { id: "big", differences: { editor: d(0.5) } },
  ];
  assert.deepEqual(sortedEntries(rows, "editor").map((r) => r.id), ["big", "small", "none"]);
  assert.deepEqual(sortedEntries(rows, "worst").map((r) => r.id), ["small", "big", "none"]);
  assert.equal(ratioText(1.004), "=");
  assert.equal(ratioText(0.8), "×0.80");
});
