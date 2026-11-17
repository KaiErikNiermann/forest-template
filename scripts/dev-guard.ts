/**
 * Request checks for the dev server's `/__dev/*` surface, which writes tree
 * source, writes image files and launches the editor.
 *
 * A peer-address check alone is not enough: any web page open in the user's
 * browser can send a cross-origin "simple" request to localhost (no preflight),
 * and DNS rebinding makes a hostile name resolve to 127.0.0.1. So the server
 * also checks the `Host` and `Origin` headers, and the state-changing routes
 * require a per-session token in a custom header (which forces a CORS
 * preflight that the server never answers positively).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";

/** Header carrying the per-session token on state-changing `/__dev/*` requests. */
export const DEV_TOKEN_HEADER = "x-forester-dev-token";

/** A fresh unguessable token, generated once at server start. */
export const newDevToken = (): string => randomBytes(32).toString("hex");

const LOOPBACK_NAMES: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `Host` is `localhost`, `127.0.0.1` or `[::1]` on exactly `port`. */
export const isAllowedHost = (host: string | undefined, port: number): boolean => {
  if (host === undefined) return false;
  const match = /^(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})$/i.exec(host.trim());
  return match !== null && LOOPBACK_NAMES.has(match[1]!.toLowerCase()) && Number(match[2]) === port;
};

/** No `Origin`, or an http origin that is a loopback name on exactly `port`. */
export const isAllowedOrigin = (origin: string | undefined, port: number): boolean => {
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "http:"
      && url.origin === origin
      && LOOPBACK_NAMES.has(url.hostname.toLowerCase())
      && Number(url.port) === port;
  } catch {
    return false;
  }
};

/** Constant-time comparison of the presented token with the session token. */
export const isValidToken = (presented: string | undefined, token: string): boolean => {
  if (presented === undefined) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Style ids are `<tree-or-hash>`-like keys; nothing outside this set reaches a source file. */
export const STYLE_ID_RE = /^[A-Za-z0-9._:/-]{1,128}$/;
