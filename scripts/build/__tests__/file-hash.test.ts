/**
 * File content hashes remembered by stat data (scripts/build/file-hash.ts): a
 * file is read again only when its size or mtime changed, or when it was
 * hashed too soon after its last write to trust the mtime (racy git).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { fileHash, resetFileHashes, saveFileHashes } from "../file-hash";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const scratch = (): string => {
  mkdirSync(".scratch", { recursive: true });
  return mkdtempSync(path.join(".scratch", "file-hash-"));
};
/** Set a file's mtime `seconds` into the past, so the memo may trust it. */
const age = (file: string, seconds: number): void => {
  const t = new Date(Date.now() - seconds * 1000);
  utimesSync(file, t, t);
};

afterEach(() => { resetFileHashes(); });

test("a file's hash is its content's; a missing file has none", async () => {
  const root = scratch();
  const file = path.join(root, "a.html");
  writeFileSync(file, "hello");
  assert.equal(await fileHash(root, file), sha("hello"));
  assert.equal(await fileHash(root, path.join(root, "missing")), null);
  rmSync(root, { recursive: true });
});

test("an unchanged, old-enough file is not read again: its remembered hash is used, also across builds", async () => {
  const root = scratch();
  const file = path.join(root, "a.html");
  writeFileSync(file, "first");
  age(file, 10);
  assert.equal(await fileHash(root, file), sha("first"));
  await saveFileHashes(root);
  resetFileHashes();
  // Unreadable now: any read would throw, so a hash back means the saved entry was used.
  chmodSync(file, 0o000);
  try {
    assert.equal(await fileHash(root, file), sha("first"));
  } finally {
    chmodSync(file, 0o644);
    rmSync(root, { recursive: true });
  }
});

test("a changed size or mtime is read again", async () => {
  const root = scratch();
  const file = path.join(root, "a.html");
  writeFileSync(file, "one");
  age(file, 10);
  assert.equal(await fileHash(root, file), sha("one"));
  writeFileSync(file, "three");
  age(file, 5);
  assert.equal(await fileHash(root, file), sha("three"), "a new size and mtime");
  rmSync(root, { recursive: true });
});

test("a file hashed right after its last write is read again next time (racily clean)", async () => {
  const root = scratch();
  const file = path.join(root, "a.html");
  // An mtime of now, set explicitly so it can be restored to the nanosecond.
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  writeFileSync(file, "aaaa");
  utimesSync(file, now, now);
  assert.equal(await fileHash(root, file), sha("aaaa"));
  // Same size, same mtime: only the racy rule makes this re-read.
  writeFileSync(file, "bbbb");
  utimesSync(file, now, now);
  assert.equal(statSync(file).mtimeMs, now.getTime());
  assert.equal(await fileHash(root, file), sha("bbbb"), "its mtime was too close to when it was hashed to trust");
  rmSync(root, { recursive: true });
});
