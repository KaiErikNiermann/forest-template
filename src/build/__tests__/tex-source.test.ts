import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { importClosure, importsOf } from "../tex-preview";
import { parseTexCall, texErrorSummary } from "../tex-source";

test("one call of each LaTeX macro is recognised, with or without a raw group", () => {
  assert.equal(parseTexCall(String.raw`\texfig!{ \[A\to B\] }`), "texfig");
  assert.equal(parseTexCall(String.raw`\texfig{ \[A\to B\] }`), "texfig");
  assert.equal(parseTexCall(String.raw`\align!{x &= 1 \\ y &= 2}`), "align");
  assert.equal(parseTexCall(String.raw`\texmath!{a \to b}`), "texmath");
  assert.equal(parseTexCall(String.raw`\infrule!{\inferrule{A}{B}}`), "infrule");
  assert.equal(parseTexCall(String.raw`\algo!{\State $x$}`), "algo");
  assert.equal(parseTexCall(String.raw`\ltexfig{https://q.uiver.app/#q=abc}!{ \[X\] }`), "ltexfig");
});

test("text that is not exactly one call is refused", () => {
  assert.equal(parseTexCall(String.raw`\texfig!{ a } }`), null, "a stray } would end the call early");
  assert.equal(parseTexCall(String.raw`\texfig!{ a } \p{b}`), null);
  assert.equal(parseTexCall(String.raw`\texfig!{ a `), null);
  assert.equal(parseTexCall(String.raw`\texfigure!{ a }`), null);
  assert.equal(parseTexCall(String.raw`\ltexfig!{ a }`), null, String.raw`\ltexfig needs its url`);
  assert.equal(parseTexCall(String.raw`\codeblock{python}{x}`), null);
  assert.equal(parseTexCall(""), null);
});

test("braces escaped in the body do not end the call", () => {
  assert.equal(parseTexCall(String.raw`\texmath!{\{x\}}`), "texmath");
});

test("the part of a failed compile's report that says what went wrong is kept", () => {
  const report = ["\t(a long list of packages)", "\t! Undefined control sequence.", "\tl.392  \\undefinedmacro", "\t                      B", "\tNo pages of output."].join("\n");
  assert.equal(texErrorSummary(report), "! Undefined control sequence.\nnear: \\undefinedmacro\n                      B");
});

test("a report without a TeX error line still yields its first lines", () => {
  assert.equal(texErrorSummary("info\n\nerror[io_error]\nno such file"), "error[io_error]\nno such file");
});

test("imports are read from a tree and followed through the trees they name", () => {
  assert.deepEqual(importsOf("\\title{x}\n\\import{base-macros}\n\\export{other}\n"), ["base-macros", "other"]);
  assert.deepEqual(importsOf(String.raw`\title{x}`), ["base-macros"]);
  const dir = mkdtempSync(path.join(tmpdir(), "tex-closure-"));
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "a.tree"), "\\import{b}\n\\import{missing}\n");
    writeFileSync(path.join(dir, "b.tree"), "\\export{a}\n");
    assert.deepEqual(importClosure(dir, ["a"]), ["a", "b"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
