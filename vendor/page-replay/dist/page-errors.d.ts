import type { ErrorSource } from "./format.js";
export interface ErrorWatchOptions {
    /** CSS selector of elements whose text is an error message, recorded when they are added. */
    readonly selector?: string;
    /**
     * Receives each error. Without it (the replayer, whose page cannot take a callback) the errors
     * are kept on `globalThis.__page_replay_watch__` as `{ events: { source, message, at }[],
     * stop }`, `at` being `performance.now()`.
     */
    readonly report?: (source: ErrorSource, message: string) => void;
}
/** Starts watching; the returned function stops it and puts `console.error` back. */
export declare function watchPageErrors(options?: ErrorWatchOptions): () => void;
