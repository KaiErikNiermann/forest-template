/**
 * Twoslash mode in the build: a TypeScript snippet gets hover nodes and the renderer's
 * popups, the cache is keyed by what produced a result and spares the backend, and a
 * backend that fails leaves the plain code block with a warning (src/build/twoslash/,
 * src/build/stages/twoslash.ts).
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { mock, test } from "node:test";
import * as cheerio from "cheerio";
import { resolveNodePositions } from "twoslash-protocol";
import { runRegistry } from "../executor";
import { makeTwoslashStage } from "../stages/twoslash";
import { createAnalyser, cacheKey } from "../twoslash/analyse";
import type { BackendResult, TwoslashBackend } from "../twoslash/backend";
import { cleanSpans, unscaffold } from "../twoslash/nodes";
import { pythonBackend } from "../twoslash/python";
import { createRegistry } from "../twoslash/registry";
import { createRenderer } from "../twoslash/render";
import { typescriptBackend } from "../twoslash/typescript";
import type { Stage } from "../types";

const scratch = (): string => {
  const dir = path.join(process.cwd(), ".scratch", "twoslash-test");
  mkdirSync(dir, { recursive: true });
  return mkdtempSync(path.join(dir, "run-"));
};

const files = {
  read: (p: string) => Promise.resolve(readFileSync(p)),
  write: (p: string, data: string) => Promise.resolve(writeFileSync(p, data)),
  exists: (p: string) => Promise.resolve(readdirSync(path.dirname(p), { withFileTypes: true }).some((e) => e.name === path.basename(p))),
  mkdir: (p: string) => {
    mkdirSync(p, { recursive: true });
    return Promise.resolve();
  },
};

/** A backend that counts its runs and reports one hover on the word `value`. */
const counting = (version = "1"): TwoslashBackend & { runs: string[] } => {
  const runs: string[] = [];
  return {
    id: "counting",
    version,
    scaffoldVersion: "none",
    langs: ["ts"],
    runs,
    run: (code): Promise<BackendResult> => {
      runs.push(code);
      const start = code.indexOf("value");
      return Promise.resolve({
        code,
        nodes: cleanSpans(code, [{ type: "hover", start, length: 5, target: "", text: "const value: 1" }]),
        errors: [],
      });
    },
  };
};

const failing: TwoslashBackend = {
  id: "failing",
  version: "1",
  scaffoldVersion: "none",
  langs: ["ts"],
  run: () => Promise.reject(new Error("the language server crashed")),
};

test("a TypeScript snippet gets hover nodes with its types, and the renderer draws them as popups", async () => {
  const backend = typescriptBackend();
  const result = await backend.run("const answer = 40 + 2;\nconst shout = String(answer).toUpperCase();\n", "ts");
  const hovers = result.nodes.filter((n) => n.type === "hover");
  assert.ok(hovers.length >= 4, `hovers: ${String(hovers.length)}`);
  const answer = hovers.find((h) => h.type === "hover" && h.target === "answer");
  assert.match(answer?.type === "hover" ? answer.text : "", /const answer: number/);
  const html = await (await createRenderer()).render({ lang: "ts", result });
  const $ = cheerio.load(html, null, false);
  assert.equal($("pre.code-block.language-ts.twoslash[data-twoslash=ts]").length, 1);
  assert.ok($(".twoslash-hover").length >= hovers.length);
  assert.match($(".twoslash-popup-code").first().text(), /const answer: number/);
});

test("a type error in a snippet is drawn as an error line, not a failure", async () => {
  const result = await typescriptBackend().run("const n: number = 'text';\n", "ts");
  assert.equal(result.errors.length, 1);
  const html = await (await createRenderer()).render({ lang: "ts", result });
  assert.match(cheerio.load(html, null, false)(".twoslash-error-line").text(), /not assignable to type 'number'/);
});

test("the cache answers a repeated snippet without running the backend, and an upgraded backend runs again", async () => {
  const dir = scratch();
  try {
    const first = counting("1");
    const analyse = createAnalyser({ registry: createRegistry([() => first]), cacheDir: dir, fs: files });
    const a = await analyse("ts", "const value = 1;");
    assert.equal(a.cached, false);
    const b = await analyse("ts", "const value = 1;");
    assert.equal(b.cached, true);
    assert.deepEqual(b.result, a.result);
    assert.equal(first.runs.length, 1, "the backend ran once for two requests");
    await analyse("ts", "const value = 2;");
    assert.equal(first.runs.length, 2, "another snippet runs it");
    // A new analyser over the same directory is a later build: the file is the cache.
    const later = createAnalyser({ registry: createRegistry([() => first]), cacheDir: dir, fs: files });
    assert.equal((await later("ts", "const value = 1;")).cached, true);
    assert.equal(first.runs.length, 2);
    const upgraded = counting("2");
    const newer = createAnalyser({ registry: createRegistry([() => upgraded]), cacheDir: dir, fs: files });
    assert.equal((await newer("ts", "const value = 1;")).cached, false);
    assert.equal(upgraded.runs.length, 1, "a new backend version is a new key");
    assert.notEqual(cacheKey(first, "ts", "x"), cacheKey(upgraded, "ts", "x"));
    assert.notEqual(cacheKey(first, "ts", "x"), cacheKey({ ...first, scaffoldVersion: "2" }, "ts", "x"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a scaffold's wrapper is not shown: nodes outside the author's text are dropped and the rest move back", () => {
  const written = "value";
  const wrapped = `fn main() {\n${written}\n}`;
  const start = wrapped.indexOf(written);
  const raw: BackendResult = {
    code: wrapped,
    nodes: resolveNodePositions(
      [
        { type: "hover", start: 0, length: 2, target: "fn", text: "keyword" },
        { type: "hover", start, length: written.length, target: written, text: "i32" },
      ],
      wrapped,
    ),
    errors: [],
  };
  const out = unscaffold({ code: wrapped, visible: [start, start + written.length] }, written, raw);
  assert.equal(out.code, written);
  assert.deepEqual(out.nodes.map((n) => [n.start, n.length, n.type === "hover" ? n.text : ""]), [[0, 5, "i32"]]);
});

test("cleanSpans drops empty, multi-line and nested spans", () => {
  const code = "let a = 1;\nlet b = 2;";
  const kept = cleanSpans(code, [
    { type: "hover", start: 0, length: code.length, target: "", text: "whole file" },
    { type: "hover", start: 4, length: 1, target: "", text: "a" },
    { type: "hover", start: 4, length: 0, target: "", text: "empty" },
    { type: "hover", start: 10, length: 1, target: "", text: "newline" },
    { type: "hover", start: 11, length: 5, target: "", text: "let b" },
    { type: "hover", start: 15, length: 1, target: "", text: "b, nested in let b" },
  ]);
  assert.deepEqual(kept.map((n) => (n.type === "hover" ? n.text : "")), ["a", "let b"]);
});

const page = (body: string): string => `<!doctype html><html><body><article>${body}</article></body></html>`;
const BLOCK = '<pre class="code-block language-ts twoslash" data-twoslash="ts" data-src="trees/0001.tree:10-60"><code class="language-ts" data-src="trees/0001.tree:10-60">const value = 1;</code></pre>';

/** The stage over a scratch forest holding one page; `stderr` is what the stage logged. */
const runStage = async (backend: TwoslashBackend, html: string): Promise<{ out: string; stderr: string; root: string }> => {
  const root = scratch();
  const input = path.join(root, "build", "stage", "inline-assets", "0001");
  mkdirSync(input, { recursive: true });
  writeFileSync(path.join(input, "index.html"), html);
  const stage: Stage = { ...makeTwoslashStage(() => createRegistry([() => backend])), dependsOn: [] };
  const writes: string[] = [];
  const spy = mock.method(process.stderr, "write", (chunk: string | Uint8Array): boolean => {
    writes.push(String(chunk));
    return true;
  });
  try {
    const result = await runRegistry(root, [stage]);
    assert.equal(result.failed, 0, "the build does not fail");
  } finally {
    spy.mock.restore();
  }
  return { out: readFileSync(path.join(root, "build", "stage", "twoslash", "0001", "index.html"), "utf8"), stderr: writes.join(""), root };
};

test("the stage replaces a Twoslash block with popups, keeping its source span for the editor", async () => {
  const backend = counting();
  const { out, root } = await runStage(backend, page(`<p>text</p>${BLOCK}`));
  try {
    const $ = cheerio.load(out);
    assert.equal($("pre.code-block.twoslash[data-twoslash=ts][data-src='trees/0001.tree:10-60']").length, 1);
    assert.equal($("pre.twoslash code[data-src='trees/0001.tree:10-60']").length, 1);
    assert.match($(".twoslash-popup-code").text(), /const value: 1/);
    assert.equal($("p").text(), "text", "the rest of the page is untouched");
    assert.equal(backend.runs.length, 1);
    // A later build of an edited page: the page is drawn again, its snippet is read from the cache.
    writeFileSync(path.join(root, "build", "stage", "inline-assets", "0001", "index.html"), page(`<p>edited</p>${BLOCK}`));
    const again = await runRegistry(root, [{ ...makeTwoslashStage(() => createRegistry([() => backend])), dependsOn: [] }]);
    assert.equal(again.failed, 0);
    const edited = cheerio.load(readFileSync(path.join(root, "build", "stage", "twoslash", "0001", "index.html"), "utf8"));
    assert.equal(edited("p").text(), "edited");
    assert.equal(edited(".twoslash-hover").length, 1);
    assert.equal(backend.runs.length, 1, "the backend did not run again for the same snippet");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a backend that fails leaves a plain code block and a warning naming the reason", async () => {
  const { out, stderr, root } = await runStage(failing, page(BLOCK));
  try {
    const $ = cheerio.load(out);
    assert.equal($("pre.twoslash").length, 0);
    assert.equal($("pre.code-block.language-ts[data-src]").length, 1, "still the code block the client highlights");
    assert.equal($("pre code").text(), "const value = 1;");
    assert.match(stderr, /WARN .*Twoslash block left plain \(trees\/0001\.tree:10-60\): the language server crashed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a language with no backend leaves a plain block too", async () => {
  const { out, stderr, root } = await runStage(counting(), page(BLOCK.replaceAll("ts", "klingon")));
  try {
    assert.equal(cheerio.load(out)("pre.twoslash").length, 0);
    assert.match(stderr, /no Twoslash backend handles the language "klingon"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const pythonReady = existsSync(path.join(process.cwd(), "src/twoslash/python/.venv/bin/python")) && !pythonBackend().version.startsWith("pyright unavailable");

test("a Python snippet gets hover nodes with inferred types, at the offsets of the names", { skip: pythonReady ? false : "run `just twoslash-python-setup` and install pyright" }, async () => {
  const code = "x = [1, 2]\nlabel = str(len(x))\n";
  const result = await pythonBackend().run(code, "python");
  const hovers = result.nodes.flatMap((n) => (n.type === "hover" ? [n] : []));
  const x = hovers.find((h) => h.start === 0);
  assert.equal(x?.text, "(variable) x: list[int]");
  assert.equal(code.slice(x?.start, (x?.start ?? 0) + (x?.length ?? 0)), "x");
  const label = hovers.find((h) => h.start === code.indexOf("label"));
  assert.equal(label?.text, "(variable) label: str");
  for (const h of hovers) assert.equal(code.slice(h.start, h.start + h.length), h.target, "a hover covers exactly its name");
  assert.deepEqual([x?.line, x?.character, label?.line, label?.character], [0, 0, 1, 0]);
  const html = await (await createRenderer()).render({ lang: "python", result });
  assert.match(cheerio.load(html, null, false)(".twoslash-popup-code").first().text(), /x: list\[int\]/);
});

test("a Python snippet cut off mid-statement still gets hovers for the names before the cut", { skip: pythonReady ? false : "run `just twoslash-python-setup` and install pyright" }, async () => {
  const result = await pythonBackend().run("total = 3\nvalues = [total,\n", "python");
  assert.ok(result.nodes.some((n) => n.type === "hover" && n.text === "(variable) total: Literal[3]"));
});

test("without the Python environment the backend rejects with the reason, and the stage leaves a plain block", async () => {
  const missing = pythonBackend({ python: "/nonexistent/twoslash-python/bin/python" });
  await assert.rejects(missing.run("x = 1", "python"), /Python Twoslash environment is not set up.*twoslash-python-setup/);
  const block = BLOCK.replaceAll("ts", "python");
  const { out, stderr, root } = await runStage(missing, page(block));
  try {
    const $ = cheerio.load(out);
    assert.equal($("pre.twoslash").length, 0);
    assert.equal($("pre.code-block.language-python").length, 1);
    assert.match(stderr, /Twoslash block left plain .*not set up/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the build's registry hands Python blocks to the Python backend and TypeScript blocks to its own", () => {
  const registry = createRegistry();
  assert.equal(registry.forLang("python")?.id, "python");
  assert.equal(registry.forLang("Py")?.id, "python");
  assert.equal(registry.forLang("ts")?.id, "typescript");
});
