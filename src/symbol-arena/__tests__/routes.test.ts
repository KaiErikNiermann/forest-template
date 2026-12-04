import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ARENA_PREFIX, handleArena, within } from "../routes";

/** What a handled request answered: its status and body. */
const answer = async (root: string, url: string): Promise<{ status: number; body: string }> => {
  const sent = { status: 0, body: "" };
  const res = {
    statusCode: 200,
    setHeader: () => res,
    end(body?: string | Buffer) { sent.status = res.statusCode; sent.body = body === undefined ? "" : String(body); },
  };
  const req = { url } as IncomingMessage;
  await handleArena({ root, trusted: () => true, compile: () => Promise.resolve("") }, req, res as unknown as ServerResponse);
  return sent;
};

const withRoot = async (body: (root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(path.join(os.tmpdir(), "arena-"));
  try {
    mkdirSync(path.join(root, "theme"));
    writeFileSync(path.join(root, "theme", "a.css"), "a{}");
    await body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("a malformed escape in a theme path is a 404, not a rejection that stops the server", async () => {
  await withRoot(async (root) => {
    assert.equal(within(path.join(root, "theme"), "%E0%A4%A"), null);
    const r = await answer(root, `${ARENA_PREFIX}/theme/%E0%A4%A`);
    assert.equal(r.status, 404);
  });
});

test("theme files are served, and paths that climb out or name nothing are 404s", async () => {
  await withRoot(async (root) => {
    assert.deepEqual(await answer(root, `${ARENA_PREFIX}/theme/a.css`), { status: 200, body: "a{}" });
    assert.equal((await answer(root, `${ARENA_PREFIX}/theme/..%2F..%2Fetc%2Fpasswd`)).status, 404);
    assert.equal((await answer(root, `${ARENA_PREFIX}/theme/gone.css`)).status, 404);
    assert.equal((await answer(root, `${ARENA_PREFIX}/theme/`)).status, 404, "a directory is not a file");
  });
});
