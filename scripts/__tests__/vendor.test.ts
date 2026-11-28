/** Every vendored package is exactly what its vendoring script wrote (scripts/vendoring.ts). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { VENDOR_DIRS } from "../vendor-forester";
import { SNAP_GUIDES_DIR } from "../vendor-snap-guides";
import { contentHash, type Manifest } from "../vendoring";

for (const dir of [...Object.values(VENDOR_DIRS), SNAP_GUIDES_DIR]) {
  test(`vendor/${path.basename(dir)} matches its manifest: change the source repository and re-vendor instead`, () => {
    const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as Manifest;
    assert.match(manifest.commit, /^[0-9a-f]{40}$/);
    assert.equal(contentHash(dir), manifest.contentHash);
  });
}
