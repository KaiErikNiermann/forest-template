// A request handler for hosts that want recordings saved by the recorder's `saveRecording`
// (`endpoint` option): plug it into any Node HTTP server or a Connect-style dev-server
// middleware (Vite's `server.middlewares.use`).
//
// It writes files on request, so it only takes what a same-origin script of the host sends:
// a JSON content type (which makes a cross-site fetch preflight first), an Origin that is the
// host's own, and a body that parses as a recording. Each recording gets a fresh unique name and
// is created exclusively, so nothing existing is overwritten.
/* eslint-disable security/detect-non-literal-fs-filename -- the directory is the host's own option, the file name is generated */
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseRecording } from "../format.js";
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const SUFFIX_BYTES = 6;
class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
async function readBody(req, maxBytes) {
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > maxBytes)
        throw new HttpError(413, "recording too large");
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        size += buf.length;
        if (size > maxBytes)
            throw new HttpError(413, "recording too large");
        chunks.push(buf);
    }
    return Buffer.concat(chunks).toString("utf8");
}
/** Whether the request's Origin (when it has one) is the host's own or an allowed one. */
function isOriginAllowed(req, allowed) {
    const origin = req.headers.origin;
    if (origin === undefined || allowed.includes(origin))
        return true;
    try {
        return new URL(origin).host === req.headers.host;
    }
    catch {
        return false;
    }
}
function checkRequest(req, allowed) {
    if (req.method !== "POST")
        throw new HttpError(405, "POST only");
    if (!isOriginAllowed(req, allowed))
        throw new HttpError(403, "cross-origin request refused");
    const type = (req.headers["content-type"] ?? "").split(";", 1)[0]?.trim().toLowerCase();
    if (type !== "application/json")
        throw new HttpError(415, "Content-Type must be application/json");
}
/** A name no earlier recording has: the time and a random suffix. */
const freshName = () => `rec-${new Date().toISOString().replaceAll(/[:.]/g, "-")}-${randomBytes(SUFFIX_BYTES).toString("hex")}.json`;
/** `POST` a recording: it is validated and saved as a new `rec-<time>-<random>.json`; answers `{ path }`. */
/** The body as a recording, or a 400 saying what is wrong with it (field names only, nothing local). */
function checkRecording(body) {
    try {
        parseRecording(JSON.parse(body));
    }
    catch (error) {
        throw new HttpError(400, `not a recording: ${error instanceof Error ? error.message : String(error)}`);
    }
}
export function recordingsHandler(options) {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const allowed = options.allowedOrigins ?? [];
    return async (req, res) => {
        try {
            checkRequest(req, allowed);
            const body = await readBody(req, maxBytes);
            checkRecording(body);
            await mkdir(options.dir, { recursive: true });
            const file = path.join(options.dir, freshName());
            // "wx" fails if the file exists: a recording never replaces anything.
            await writeFile(file, body, { flag: "wx" });
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ path: path.relative(options.relativeTo ?? options.dir, file) }));
        }
        catch (error) {
            if (error instanceof HttpError) {
                res.statusCode = error.status;
                res.end(error.message);
                return;
            }
            // Anything else is the server's own failure (a directory it cannot create or write): its message
            // names local paths, which stay in the server's log rather than going to the client.
            console.error("page-replay: a recording could not be saved:", error);
            res.statusCode = 500;
            res.end("the recording could not be saved");
        }
    };
}
//# sourceMappingURL=server.js.map