/**
 * Snapshots of a page at chosen moments of a replay: a screenshot and the page's HTML at each recording
 * time asked for, written to a directory beside the replay. Taken from the replayer's `sample` hook,
 * so each one waits for the replay to reach its time; taking it holds the replay for as long as the
 * screenshot takes (tens of ms), which shows in the result's maxLagMs.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- the directory is the caller's (a CLI argument) */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
/** How often the replay is sampled for snapshots, in recording ms: the most a snapshot can come late. */
export const SNAPSHOT_STEP_MS = 25;
/** The page as the snapshot of `atMs` keeps it: `at-<ms>.png` and `at-<ms>.html` in `dir`. */
const take = async (page, dir, atMs, takenMs) => {
    const base = path.join(dir, `at-${String(Math.round(atMs))}`);
    const screenshot = `${base}.png`;
    const html = `${base}.html`;
    await page.screenshot({ path: screenshot });
    await writeFile(html, await page.content());
    return { atMs, takenMs, screenshot, html };
};
/**
 * A `sample` for `replay` that snapshots the page at each of `times` (recording ms) into `dir`, and the
 * snapshots taken so far. Times are taken in order; one past the recording's end is never reached.
 */
export const snapshotsAt = (times, dir) => {
    const pending = times.toSorted((a, b) => a - b);
    const taken = [];
    let made = false;
    const run = async (page, elapsedMs) => {
        if (!made) {
            await mkdir(dir, { recursive: true });
            made = true;
        }
        while (pending.length > 0 && (pending[0] ?? Infinity) <= elapsedMs) {
            const atMs = pending.shift() ?? 0;
            taken.push(await take(page, dir, atMs, elapsedMs));
        }
    };
    return { sample: { everyMs: SNAPSHOT_STEP_MS, run }, taken };
};
//# sourceMappingURL=snapshots.js.map