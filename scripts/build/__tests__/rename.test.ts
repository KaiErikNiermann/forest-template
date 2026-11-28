import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { renameInForest } from "../rename";

test("a rename moves the file and rewrites references in nested tree dirs and link aliases", async () => {
  const root = mkdtempSync(path.join(__dirname, "..", "..", "..", ".scratch", "rename-"));
  try {
    mkdirSync(path.join(root, "trees", "refs"), { recursive: true });
    writeFileSync(path.join(root, ".forester-links.json"), JSON.stringify({ customPatterns: [{ pattern: String.raw`\cite{`, closingChar: "}", triggerChar: "{" }] }));
    writeFileSync(path.join(root, "trees", "0001.tree"), String.raw`\title{A} \transclude{0002} \cite{0002} % \ref{0002}`);
    writeFileSync(path.join(root, "trees", "refs", "0002.tree"), String.raw`\title{B}`);
    const out = await renameInForest(root, "0002", "book");
    assert.ok(out.ok);
    assert.equal(readFileSync(path.join(root, "trees", "0001.tree"), "utf8"), String.raw`\title{A} \transclude{book} \cite{book} % \ref{0002}`);
    assert.ok(existsSync(path.join(root, "trees", "refs", "book.tree")) && !existsSync(path.join(root, "trees", "refs", "0002.tree")));
    const refused = await renameInForest(root, "0001", "BOOK");
    assert.ok(!refused.ok && /already claimed/.test(refused.reason));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
