import type { RecEvent } from "../format.js";
export interface Clock {
    /** Milliseconds on a monotonic clock. */
    now(): number;
    sleep(ms: number): Promise<void>;
}
export declare const systemClock: Clock;
/**
 * Whether event `i` has been overtaken at `elapsedMs` (recording time): the very next event is
 * of the same stream and already due, so playing `i` would show nothing the next does not.
 */
export declare function isOvertaken(events: readonly RecEvent[], i: number, elapsedMs: number): boolean;
export interface Sampler {
    readonly everyMs: number;
    /** Called about every `everyMs` of recording time while the replay waits. */
    readonly run: (elapsedMs: number) => Promise<void>;
}
export interface PlayDeps {
    readonly clock: Clock;
    /** 1 is the recorded timing, 2 twice as fast. */
    readonly speed: number;
    /** Plays one event. */
    readonly apply: (e: RecEvent, index: number) => Promise<void>;
    readonly sampler?: Sampler;
    /** Recording time kept after the last event before returning; default 1000. */
    readonly tailMs?: number;
}
export interface PlayStats {
    readonly applied: number;
    readonly dropped: number;
    /** The most any event was played after its recorded time, recording ms. */
    readonly maxLagMs: number;
    /** Recording ms elapsed when the replay finished. */
    readonly elapsedMs: number;
}
/** Plays `events` at their recorded times (scaled by `speed`), dropping overtaken ones. */
export declare function playSchedule(events: readonly RecEvent[], durationMs: number, deps: PlayDeps): Promise<PlayStats>;
