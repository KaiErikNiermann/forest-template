/** The vendored extension artifacts are exactly what `just vendor-forester` wrote (scripts/vendor-forester.ts). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { contentHash, VENDOR_DIRS, type Manifest } from "../vendor-forester";

for (const [name, dir] of Object.entries(VENDOR_DIRS)) {
  test(`vendor/${path.basename(dir)} matches its manifest: change it in vscode-forester and re-vendor instead (${name})`, () => {
    const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as Manifest;
    assert.match(manifest.commit, /^[0-9a-f]{40}$/);
    assert.equal(contentHash(dir), manifest.contentHash);
  });
}
