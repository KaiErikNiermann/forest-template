import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { nextAddress } from "@forester/core";
import { forestClaims } from "../addresses";

test("claims come from the configured tree dirs' files and inline subtrees, not from subdirectories", async () => {
  const root = mkdtempSync(path.join(__dirname, "..", "..", "..", ".scratch", "addresses-"));
  try {
    writeFileSync(path.join(root, "forest.toml"), '[forest]\ntrees = ["notes"]\n');
    mkdirSync(path.join(root, "notes", "deeper"), { recursive: true });
    writeFileSync(path.join(root, "notes", "0003.tree"), "\\subtree[0007]{x}\n");
    writeFileSync(path.join(root, "notes", "deeper", "0009.tree"), "");
    writeFileSync(path.join(root, "notes", "ref-0002.tree"), "");
    const claims = await forestClaims(root);
    assert.deepEqual([...claims.fileStems].sort(), ["0003", "ref-0002"]);
    assert.deepEqual(claims.inlineStems, ["0007"]);
    assert.equal(nextAddress(claims), "0008");
    assert.equal(nextAddress(claims, { prefix: "ref" }), "ref-0003");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
