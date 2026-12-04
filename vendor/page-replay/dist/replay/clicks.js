/**
 * Which click of a series each recorded press is. A double click sent through the browser's input
 * (CDP Input, Juggler) only counts as one when each press says its place in the series; the browser
 * does not count presses on its own, so a replay that sends every press as a first click fires no
 * dblclick, and a page that opens an editor on a double click opens nothing.
 */
/** How long after one press the next still continues the series: the common OS double-click time. */
export const CLICK_INTERVAL_MS = 500;
/** How far the pointer may have moved between presses of one series, in CSS px. */
export const CLICK_SLOP_PX = 4;
/** Counts presses into series: `press` gives each its place, 1 for a press that starts a new series. */
export const createClickCounter = () => {
    let last = null;
    return {
        press: (p) => {
            const continues = last !== null && p.button === last.button && p.t - last.t <= CLICK_INTERVAL_MS
                && Math.abs(p.x - last.x) <= CLICK_SLOP_PX && Math.abs(p.y - last.y) <= CLICK_SLOP_PX;
            const count = continues && last !== null ? last.count + 1 : 1;
            last = { ...p, count };
            return count;
        },
    };
};
//# sourceMappingURL=clicks.js.map