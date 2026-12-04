import type { IncomingMessage, ServerResponse } from "node:http";
export interface RecordingsHandlerOptions {
    /** Directory the recordings are written to (created when missing). */
    readonly dir: string;
    /** Larger bodies are refused; default 64 MiB. */
    readonly maxBytes?: number;
    /** The answer's `path` is relative to this; default `dir`. */
    readonly relativeTo?: string;
    /** Origins accepted besides the request's own host, e.g. a dev proxy's. */
    readonly allowedOrigins?: readonly string[];
}
export declare function recordingsHandler(options: RecordingsHandlerOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
