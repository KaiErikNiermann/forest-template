/**
 * The block mover's places (scripts/dev/source-edit/slots.ts): lines that
 * would coincide are told apart, and the pointer picks one line, the deeper
 * the further right.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { DROP_REACH, LEVEL_INSET, distinguish, nearestSlot, type Slot } from "../../dev/source-edit/slots";

const slot = (targetId: string, index: number, top: number, left = 100, width = 500): Slot => ({ target: { targetId, index }, top, left, width });
const key = (s: Slot): string => `${s.target.targetId}:${s.target.index}`;

test("places that would draw the same line are inset by depth, and others are left alone", () => {
  const [shallow, deep, apart] = distinguish([slot("r", 3, 200), slot("r.2.1", 2, 201), slot("r", 5, 400)]);
  assert.equal(shallow!.left, 100);
  assert.equal(deep!.left, 100 + LEVEL_INSET);
  assert.equal(apart!.left, 100);
});

test("after distinguishing, no two places share a line", () => {
  const arb = fc.array(fc.record({
    id: fc.constantFrom("r", "r.1", "r.2", "r.2.1", "r.2.1.0", "r.3"),
    index: fc.nat({ max: 4 }),
    top: fc.constantFrom(100, 101, 102, 200, 300),
  }), { minLength: 1, maxLength: 8 }).map((xs) => [...new Map(xs.map((x) => [`${x.id}:${x.index}`, slot(x.id, x.index, x.top)])).values()]);
  fc.assert(fc.property(arb, (slots) => {
    const lines = distinguish(slots);
    for (const a of lines) {
      for (const b of lines) {
        if (key(a) === key(b)) continue;
        const sameLine = Math.abs(a.top - b.top) <= 3 && Math.abs(a.left - b.left) <= 3;
        assert.ok(!sameLine, `${key(a)} and ${key(b)} draw one line`);
      }
    }
  }), { seed: 1126, numRuns: 500 });
});

test("the pointer picks the nearest place, and among tied ones the deeper the further right it is", () => {
  const lines = distinguish([slot("r", 3, 200), slot("r.2.1", 2, 200), slot("r", 1, 120)]);
  assert.equal(key(nearestSlot(lines, 105, 199)!), "r:3", "left of the inset: the shallow place");
  assert.equal(key(nearestSlot(lines, 100 + LEVEL_INSET + 2, 199)!), "r.2.1:2", "past the inset: the deeper place");
  assert.equal(key(nearestSlot(lines, 300, 125)!), "r:1", "nearest by height");
  assert.equal(nearestSlot(lines, 300, 200 + DROP_REACH + 5), undefined, "out of reach: none");
});
