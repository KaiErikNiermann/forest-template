/** The vendored @forester/core is exactly what `just vendor-core` wrote (scripts/vendor-core.ts). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { contentHash, VENDOR_DIR, type Manifest } from "../vendor-core";

test("vendor/forester-core matches its manifest: edit forester-core in vscode-forester and re-vendor instead", () => {
  const manifest = JSON.parse(readFileSync(path.join(VENDOR_DIR, "manifest.json"), "utf8")) as Manifest;
  assert.match(manifest.commit, /^[0-9a-f]{40}$/);
  assert.equal(contentHash(VENDOR_DIR), manifest.contentHash);
});
