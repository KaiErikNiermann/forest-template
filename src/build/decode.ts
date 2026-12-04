/**
 * Decoding a percent-escaped piece of a request URL. decodeURIComponent throws a URIError on a
 * malformed escape (`%E0%A4%A`), which any client can send; a dev-server route that let it throw
 * answered 500, or, inside a promise nothing handled, stopped the server (d3d9438).
 */

/** `s` with its percent escapes decoded, or null when an escape is malformed. */
export const decodedOrNull = (s: string): string | null => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};
