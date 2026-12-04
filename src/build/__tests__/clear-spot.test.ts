/**
 * The spot chooser for small floating controls (src/dev/source-edit/clear-spot.ts):
 * the candidate covering the least text wins, the earliest on a tie.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { clearestSpot } from "../../dev/source-edit/clear-spot";

const box = (left: number, top: number, width = 100, height = 20) => ({ left, top, width, height });

test("the first candidate wins when none covers anything, or all cover the same", () => {
  assert.equal(clearestSpot([box(0, 0), box(200, 0)], []), 0);
  assert.equal(clearestSpot([box(0, 0), box(200, 0)], [box(0, 0, 400, 20)]), 0);
});

test("a short title above the formula: the spot past its end wins over the one on it", () => {
  const title = box(30, 140, 90, 30);
  // Above at the formula's start (on the title), above at the column's end (clear), below (clear but later).
  assert.equal(clearestSpot([box(110, 144), box(630, 144), box(110, 210)], [title]), 1);
});

test("less covered beats more covered, whatever the order", () => {
  const text = [box(0, 0, 300, 20), box(0, 40, 50, 20)];
  assert.equal(clearestSpot([box(0, 0), box(0, 40)], text), 1);
});
