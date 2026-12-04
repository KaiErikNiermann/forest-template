// When each recorded event is played. Pure: the clock and the action are passed in, so the
// timing logic is tested with a fake clock and no browser.
//
// Lesson from the first replayer (one browser call per pointer move): each call costs a few
// milliseconds, so playing every one of a few thousand moves fell 8-27 s behind the person's
// timing. A move the next move of the same pointer has already overtaken carries no information
// anyone could have seen, so it is dropped when the replay is behind, and the timing stays the
// recording's.
export const systemClock = {
    now: () => performance.now(),
    sleep: (ms) => new Promise((resolve) => {
        setTimeout(resolve, ms);
    }),
};
/**
 * The stream an event belongs to when a later event of the same stream makes it redundant (a
 * pointer's moves, one element's scroll position), or undefined for events that all matter.
 */
function streamOf(e) {
    switch (e.type) {
        case "move": {
            return `move:${String(e.pointerId)}`;
        }
        case "scroll": {
            return `scroll:${e.target}`;
        }
        case "resize":
        case "viewport": {
            return e.type;
        }
        default: {
            return undefined;
        }
    }
}
/**
 * Whether event `i` has been overtaken at `elapsedMs` (recording time): the very next event is
 * of the same stream and already due, so playing `i` would show nothing the next does not.
 */
export function isOvertaken(events, i, elapsedMs) {
    const e = events[i];
    const next = events[i + 1];
    if (!e || !next)
        return false;
    const stream = streamOf(e);
    return stream !== undefined && stream === streamOf(next) && elapsedMs >= next.t;
}
/** Plays `events` at their recorded times (scaled by `speed`), dropping overtaken ones. */
export async function playSchedule(events, durationMs, deps) {
    const { clock, speed, sampler } = deps;
    if (speed <= 0 || Number.isNaN(speed))
        throw new RangeError(`speed must be positive, got ${String(speed)}`);
    const start = clock.now();
    const elapsed = () => (clock.now() - start) * speed;
    let nextSample = 0;
    const waitUntil = async (t) => {
        while (elapsed() < t) {
            if (sampler && elapsed() >= nextSample) {
                await sampler.run(elapsed());
                nextSample += sampler.everyMs;
                continue;
            }
            const until = sampler ? Math.min(t, nextSample) : t;
            await clock.sleep(Math.max(1, (until - elapsed()) / speed));
        }
    };
    let applied = 0;
    let dropped = 0;
    let maxLagMs = 0;
    for (const [i, e] of events.entries()) {
        await waitUntil(e.t);
        if (isOvertaken(events, i, elapsed())) {
            dropped += 1;
            continue;
        }
        maxLagMs = Math.max(maxLagMs, elapsed() - e.t);
        await deps.apply(e, i);
        applied += 1;
    }
    await waitUntil(durationMs + (deps.tailMs ?? 1000));
    return { applied, dropped, maxLagMs, elapsedMs: elapsed() };
}
//# sourceMappingURL=schedule.js.map