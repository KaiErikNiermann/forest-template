/*
 * The pure half of moving blocks by touch (lift.ts): when a hold lifts, when a
 * swipe on a lifted block counts, and which place a step up or down goes to.
 * Unit-tested in scripts/build/__tests__/block-gesture.test.ts.
 *
 * The rules are the board's (principled-design, mobile-and-touch.md): a hold
 * of 480 ms within 8 px lifts; a swipe counts when mostly along its axis and
 * past a third of the block (at least 56 px), or as a flick.
 */

import type { Slot } from "./slots";

export const HOLD_MS = 480;
/** How far a finger may drift during a hold before it counts as a scroll. */
export const HOLD_SLOP = 8;
/** After a hold or a swipe, the click the browser sends next is swallowed, for this long at most. */
export const SWALLOW_MS = 350;

const MIN_SWIPE = 56;
const FLICK_DISTANCE = 24;
const FLICK_SPEED = 0.5;
const AXIS_RATIO = 1.5;

export type Direction = "up" | "down";

/**
 * Whether a finger that moved (`dx`, `dy`) in `ms` over a block `height` tall
 * swiped it up or down: $|dy| \ge 1.5\,|dx|$ and either
 * $|dy| \ge \max(56, \text{height}/3)$ or a flick, $|dy| \ge 24 \land |dy|/\text{ms} \ge 0.5$.
 */
export const swipeOf = (dx: number, dy: number, ms: number, height: number): Direction | null => {
  const along = Math.abs(dy);
  if (along < AXIS_RATIO * Math.abs(dx)) return null;
  const far = along >= Math.max(MIN_SWIPE, height / 3);
  const flick = along >= FLICK_DISTANCE && along / Math.max(ms, 1) >= FLICK_SPEED;
  if (!far && !flick) return null;
  return dy < 0 ? "up" : "down";
};

/** Whether a finger that moved (`dx`, `dy`) is still holding still. */
export const stillHolding = (dx: number, dy: number): boolean => Math.hypot(dx, dy) <= HOLD_SLOP;

/**
 * The place one step `direction` from a block whose box runs from `top` to
 * `bottom` (page coordinates): the nearest line above its top, or below its
 * bottom. `slots` are sorted by top, as fetchSlots returns them; of lines at
 * one height the shallowest (leftmost) is taken.
 */
export const stepSlot = (slots: readonly Slot[], top: number, bottom: number, direction: Direction): Slot | undefined => {
  if (direction === "down") return slots.find((s) => s.top > bottom + 1);
  const above = slots.filter((s) => s.top < top - 1);
  const nearest = above.at(-1);
  return nearest === undefined ? undefined : above.find((s) => s.top === nearest.top);
};

/** The longest gap between the taps of a double tap, and how far apart they may land. */
export const DOUBLE_TAP_MS = 320;
export const DOUBLE_TAP_SLOP = 24;

export interface Tap {
  readonly x: number;
  readonly y: number;
  /** When the finger lifted, in ms. */
  readonly at: number;
}

/** Whether `next` is the second tap of a double tap begun by `previous`. */
export const isDoubleTap = (previous: Tap | null, next: Tap): boolean =>
  previous !== null && next.at - previous.at <= DOUBLE_TAP_MS && Math.hypot(next.x - previous.x, next.y - previous.y) <= DOUBLE_TAP_SLOP;
