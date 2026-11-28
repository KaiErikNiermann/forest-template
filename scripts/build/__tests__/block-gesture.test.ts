/**
 * Moving blocks by touch, the pure half (scripts/dev/source-edit/gesture.ts):
 * which swipes count, when a hold is still a hold, and where a step goes.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { DOUBLE_TAP_MS, DOUBLE_TAP_SLOP, HOLD_SLOP, isDoubleTap, stepSlot, stillHolding, swipeOf } from "../../dev/source-edit/gesture";
import type { Slot } from "../../dev/source-edit/slots";

test("a slow swipe counts once it passes a third of the block, and at least 56 px", () => {
  assert.equal(swipeOf(0, -55, 1000, 60), null);
  assert.equal(swipeOf(0, -56, 1000, 60), "up");
  assert.equal(swipeOf(0, 70, 1000, 300), null, "a third of a tall block is 100 px");
  assert.equal(swipeOf(0, 100, 1000, 300), "down");
});

test("a flick counts early: 24 px at 0.5 px/ms", () => {
  assert.equal(swipeOf(0, 30, 40, 300), "down");
  assert.equal(swipeOf(0, 30, 100, 300), null, "too slow");
  assert.equal(swipeOf(0, 20, 10, 300), null, "too short");
});

test("a swipe that is not mostly vertical never counts", () => {
  assert.equal(swipeOf(80, 100, 1000, 60), null);
  assert.equal(swipeOf(60, 100, 1000, 60), "down");
  fc.assert(fc.property(fc.double({ min: -500, max: 500, noNaN: true }), fc.double({ min: -500, max: 500, noNaN: true }), fc.double({ min: 1, max: 2000, noNaN: true }), fc.double({ min: 10, max: 800, noNaN: true }),
    (dx, dy, ms, height) => {
      const swipe = swipeOf(dx, dy, ms, height);
      if (swipe === null) return;
      assert.ok(Math.abs(dy) >= 1.5 * Math.abs(dx));
      assert.equal(swipe, dy < 0 ? "up" : "down");
    }));
});

test("a hold survives a drift up to 8 px, not past it", () => {
  assert.ok(stillHolding(5, 6));
  assert.ok(stillHolding(HOLD_SLOP, 0));
  assert.ok(!stillHolding(6, 6));
});

const at = (top: number, left = 100, id = `r:${top}`): Slot => ({ target: { targetId: id, index: 0 }, top, left, width: 400 });

test("a step goes to the nearest line beyond the block's edge, shallowest first", () => {
  const slots = [at(100), at(180), at(180, 116, "deep"), at(400), at(460)];
  // The block runs from 200 to 380.
  assert.equal(stepSlot(slots, 200, 380, "up")?.top, 180);
  assert.equal(stepSlot(slots, 200, 380, "up")?.left, 100, "the shallow line of the two at 180");
  assert.equal(stepSlot(slots, 200, 380, "down")?.top, 400);
  assert.equal(stepSlot(slots, 50, 80, "up"), undefined, "nothing above the first block");
  assert.equal(stepSlot(slots, 470, 500, "down"), undefined, "nothing below the last");
  // A line at the block's own edges (within a pixel) is where it already is.
  assert.equal(stepSlot([at(200), at(380)], 200, 380, "up"), undefined);
  assert.equal(stepSlot([at(200), at(380)], 200, 380, "down"), undefined);
});

test("a second tap counts as a double tap only soon after and near the first", () => {
  const first = { x: 100, y: 200, at: 1000 };
  assert.equal(isDoubleTap(null, first), false);
  assert.equal(isDoubleTap(first, { x: 110, y: 205, at: 1000 + DOUBLE_TAP_MS }), true);
  assert.equal(isDoubleTap(first, { x: 100, y: 200, at: 1001 + DOUBLE_TAP_MS }), false);
  assert.equal(isDoubleTap(first, { x: 100 + DOUBLE_TAP_SLOP + 1, y: 200, at: 1100 }), false);
});
