import { test } from "node:test";
import assert from "node:assert/strict";
import { projectSources, StaleCode } from "../dev-stale";

const ROOT = "/work/notes";

test("only the project's own loaded sources are watched", () => {
  const loaded = [
    "/work/notes/server.ts",
    "/work/notes/src/build/rename.ts",
    "/work/notes/node_modules/ws/index.js",
    "/work/notes/.scratch/e2e/forests/x/src/a.ts",
    "/elsewhere/vendor.js",
    "/work/notes-other/server.ts",
  ];
  assert.deepEqual(projectSources(loaded, ROOT), ["/work/notes/server.ts", "/work/notes/src/build/rename.ts"]);
});

test("a changed file is reported once, project-relative, in the order seen", () => {
  const stale = new StaleCode(ROOT);
  assert.deepEqual(stale.files(), []);
  assert.equal(stale.note("/work/notes/src/dev-lsp.ts"), true);
  assert.equal(stale.note("/work/notes/src/dev-lsp.ts"), false);
  assert.equal(stale.note("/work/notes/server.ts"), true);
  assert.deepEqual(stale.files(), ["src/dev-lsp.ts", "server.ts"]);
});
