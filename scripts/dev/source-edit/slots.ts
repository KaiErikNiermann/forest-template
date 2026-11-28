/*
 * The places a dragged block may land, as lines on the page, and which one a
 * pointer picks: the pure half of the block mover (blocks.ts), unit-tested in
 * scripts/build/__tests__/block-slots.test.ts.
 */

export interface Target {
  readonly targetId: string;
  readonly index: number;
}

/** A place on the page a dragged block may land: a target and where its line is drawn. */
export interface Slot {
  readonly target: Target;
  readonly top: number;
  readonly left: number;
  readonly width: number;
}

/** How far each level of nesting insets a line that would otherwise draw over another. */
export const LEVEL_INSET = 16;

/**
 * Places that would draw the same line (the end of a nested list and the
 * start of the item after it, say) are told apart by depth, as Notion does:
 * the deeper the place, the further its line is inset. The pointer's
 * horizontal position then picks the level (see `nearestSlot`).
 */
export const distinguish = (slots: readonly Slot[]): Slot[] => {
  // Rank by depth, then by target and index, so two places at one depth (one
  // list ending where the next begins, or either side of an empty child) are
  // told apart too.
  const rank = (s: Slot): string =>
    `${String(s.target.targetId.split(".").length).padStart(3, "0")} ${s.target.targetId} ${String(s.target.index).padStart(4, "0")}`;
  return slots.map((slot) => {
    const twins = slots.filter((o) => Math.abs(o.top - slot.top) <= 3 && Math.abs(o.left - slot.left) <= 3);
    const below = new Set(twins.map(rank).filter((r) => r < rank(slot))).size;
    const inset = below * LEVEL_INSET;
    return inset === 0 ? slot : { ...slot, left: slot.left + inset, width: Math.max(LEVEL_INSET, slot.width - inset) };
  });
};

/** How far from a place, in CSS px, a pointer still drops there; further away a release cancels. */
export const DROP_REACH = 40;

/**
 * The allowed place nearest (`x`, `y`), or none within reach. Places tied in
 * distance (lines told apart by `distinguish`) go to the one inset furthest
 * that still starts at or left of the pointer: moving right picks a deeper level.
 */
export const nearestSlot = (slots: readonly Slot[], x: number, y: number): Slot | undefined => {
  const scored = slots.map((slot) => {
    const dx = x < slot.left ? slot.left - x : Math.max(0, x - (slot.left + slot.width));
    return { slot, distance: Math.abs(y - slot.top) + dx / 4 };
  });
  const best = Math.min(...scored.map((s) => s.distance));
  // Also when there are no places at all (the minimum of nothing is Infinity).
  if (best > DROP_REACH) return undefined;
  const tied = scored.filter((s) => s.distance <= best + 1).map((s) => s.slot);
  const reached = tied.filter((s) => s.left <= x);
  const pool = reached.length > 0 ? reached : tied;
  return pool.reduce((a, b) => (b.left > a.left ? b : a), pool[0]!);
};
