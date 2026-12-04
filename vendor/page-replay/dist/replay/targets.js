// Aiming a press at the element it landed on in the recording rather than at the recorded
// coordinates, so a recording survives a layout change: the element moved or resized, the press
// still hits it. Pure functions here; the replayer asks the page for the element's box.
/** A CSS string literal, for the value inside an attribute selector. */
const cssString = (value) => {
    const escaped = value.replaceAll(/[\\"]/g, (c) => `\\${c}`).replaceAll("\n", "\\a ");
    return `"${escaped}"`;
};
/** The CSS selector for an anchor: `[attr="anchor"]` for an attribute name, else the host's function. */
export const anchorSelector = (by, anchor) => typeof by === "string" ? `[${by}=${cssString(anchor)}]` : by(anchor);
/** Where `target` is in `box`: the recorded offset, scaled by how much the box has grown. */
export function aimPoint(target, box) {
    const sx = target.w > 0 && box.width > 0 ? box.width / target.w : 1;
    const sy = target.h > 0 && box.height > 0 ? box.height / target.h : 1;
    return { x: box.left + target.dx * sx, y: box.top + target.dy * sy };
}
/**
 * The shift each pointer's press carries: how far the replay aims from the recorded spot. A press
 * sets it, and every later event of that pointer up to its release is shifted the same way, so a
 * drag or a double click keeps its shape.
 */
export function createShifts() {
    const shifts = new Map();
    return {
        set: (pointerId, dx, dy) => {
            shifts.set(pointerId, { dx, dy });
        },
        clear: (pointerId) => {
            shifts.delete(pointerId);
        },
        has: (pointerId) => shifts.has(pointerId),
        apply(e) {
            const shift = shifts.get(e.pointerId);
            return shift === undefined ? e : { ...e, x: e.x + shift.dx, y: e.y + shift.dy };
        },
    };
}
//# sourceMappingURL=targets.js.map