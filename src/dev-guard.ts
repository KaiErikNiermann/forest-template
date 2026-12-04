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

/** The names a request may use: the loopback ones, and the LAN address when LAN mode is on. */
const namesFor = (lanHost: string | undefined): ReadonlySet<string> =>
  lanHost === undefined ? LOOPBACK_NAMES : new Set([...LOOPBACK_NAMES, lanHost.toLowerCase()]);

/** `Host` is `localhost`, `127.0.0.1`, `[::1]` or `lanHost` (when given) on exactly `port`. */
export const isAllowedHost = (host: string | undefined, port: number, lanHost?: string): boolean => {
  if (host === undefined) return false;
  const match = /^(\[[^\]]*\]|[^:\s]+):(\d{1,5})$/.exec(host.trim());
  return match !== null && namesFor(lanHost).has(match[1]!.toLowerCase()) && Number(match[2]) === port;
};

/** No `Origin`, or an http origin on an allowed name (see isAllowedHost) and exactly `port`. */
export const isAllowedOrigin = (origin: string | undefined, port: number, lanHost?: string): boolean => {
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "http:"
      && url.origin === origin
      && namesFor(lanHost).has(url.hostname.toLowerCase())
      && Number(url.port) === port;
  } catch {
    return false;
  }
};

/**
 * LAN mode (opt-in, server.ts DEV_LAN_HOST): a device on the LAN is let in by
 * opening the printed URL once with `?lan=<token>`, which sets this cookie.
 * Plain HTTP, so anyone who can read the LAN's traffic can read it too: for a
 * home network, not a shared one.
 */
export const LAN_COOKIE = "forester_dev_lan";

/** The LAN cookie's value from a `Cookie` header, if present. */
export const lanCookieOf = (header: string | undefined): string | undefined => {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === LAN_COOKIE) return part.slice(eq + 1).trim();
  }
  return undefined;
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

/**
 * Where the LAN handshake (`?lan=<token>`) redirects: the same path on this
 * server, without the token. A path the browser would read as another host
 * (`//host/…`, or `/\host/…`, which browsers treat alike) becomes `/`, so the
 * redirect never leaves this server.
 */
export const lanRedirectTarget = (pathOnly: string, query: string): string => {
  const local = pathOnly.startsWith("/") && !/^\/[/\\]/.test(pathOnly) ? pathOnly : "/";
  return query === "" ? local : `${local}?${query}`;
};
