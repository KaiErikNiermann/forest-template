import { test } from "node:test";
import assert from "node:assert/strict";
import { isAllowedHost, isAllowedOrigin, isValidToken, newDevToken, STYLE_ID_RE } from "../dev-guard";

test("Host must be a loopback name on the server's own port", () => {
  for (const ok of ["localhost:1313", "127.0.0.1:1313", "[::1]:1313", "LOCALHOST:1313"]) {
    assert.equal(isAllowedHost(ok, 1313), true, ok);
  }
  for (const bad of ["evil.example:1313", "localhost:80", "localhost", "127.0.0.1.evil.example:1313", undefined, ""]) {
    assert.equal(isAllowedHost(bad, 1313), false, String(bad));
  }
});

test("Origin is absent or the server's own loopback origin", () => {
  assert.equal(isAllowedOrigin(undefined, 1313), true);
  assert.equal(isAllowedOrigin("http://localhost:1313", 1313), true);
  assert.equal(isAllowedOrigin("http://127.0.0.1:1313", 1313), true);
  for (const bad of ["null", "http://evil.example", "http://localhost:8000", "https://localhost:1313", "http://localhost.evil.example:1313"]) {
    assert.equal(isAllowedOrigin(bad, 1313), false, bad);
  }
});

test("token comparison rejects missing, short and wrong tokens", () => {
  const token = newDevToken();
  assert.equal(token.length, 64);
  assert.equal(isValidToken(token, token), true);
  assert.equal(isValidToken(undefined, token), false);
  assert.equal(isValidToken(token.slice(1), token), false);
  assert.equal(isValidToken(newDevToken(), token), false);
});

test("style ids use a strict charset", () => {
  assert.match("tbl-1a2b3c", STYLE_ID_RE);
  assert.match("fig:0abc/x.y_z", STYLE_ID_RE);
  for (const bad of ["", "a b", "a\nb", String.raw`a\b`, "x".repeat(129), "a;b", "a\"b"]) assert.doesNotMatch(bad, STYLE_ID_RE);
});
