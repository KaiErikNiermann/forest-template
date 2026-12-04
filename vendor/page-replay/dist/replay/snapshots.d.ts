import type { ReplayOptions } from "./replayer.js";
export interface Snapshot {
    /** The recording time it was asked for, ms. */
    readonly atMs: number;
    /** The recording time it was taken at: the first sample at or after `atMs`. */
    readonly takenMs: number;
    readonly screenshot: string;
    readonly html: string;
}
/** How often the replay is sampled for snapshots, in recording ms: the most a snapshot can come late. */
export declare const SNAPSHOT_STEP_MS = 25;
/**
 * A `sample` for `replay` that snapshots the page at each of `times` (recording ms) into `dir`, and the
 * snapshots taken so far. Times are taken in order; one past the recording's end is never reached.
 */
export declare const snapshotsAt: (times: readonly number[], dir: string) => {
    readonly sample: NonNullable<ReplayOptions["sample"]>;
    readonly taken: Snapshot[];
};
