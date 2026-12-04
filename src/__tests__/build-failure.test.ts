/** The build panel's failure view (src/dev/build-failure.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { failureView } from "../dev/build-failure";

test("a forester parse error: short headline, the error without the info notice", () => {
  const detail = [
    "subprocess failed (exit 1): forester build --no-theme --persist-tex forest.toml",
    " ￫ info[using_default_option]",
    " ￭ Configuration option forest.latex.max_latex_passes is not set. Using default value.",
    "",
    " ￫ error[parse_error]",
    " ￭ trees/0007.tree",
    String.raw` 15 |     Ip) = \top`,
    '    ^ syntax error, unexpected ")"',
  ].join("\n");
  const v = failureView(detail);
  assert.equal(v.headline, "forester build exited 1");
  assert.doesNotMatch(v.body, /using_default_option|max_latex_passes/);
  assert.match(v.body, /error\[parse_error\][\s\S]*trees\/0007\.tree[\s\S]*unexpected "\)"/);
  assert.equal(v.full, detail);
});

test("a path to a script names the script; a one-line failure keeps its line", () => {
  assert.equal(failureView("subprocess failed (exit 1): node /a/b/extract --out=x\nboom").headline, "node extract exited 1");
  assert.equal(failureView("subprocess failed (exit 2): just --list").headline, "just exited 2");
  assert.deepEqual(failureView("stage threw: nope"), { headline: "stage threw: nope", body: "", full: "stage threw: nope" });
});

test("only notices: the body is empty rather than the notice", () => {
  assert.equal(failureView("subprocess failed (exit 1): forester build\n ￫ info[x]\n ￭ y").body, "");
});

test("a LaTeX failure shows TeX's error and the line it is on, not the log around it", () => {
  const detail = [
    "subprocess failed (exit 1): forester build --no-theme --persist-tex forest.toml",
    " ￫ info[using_default_option]",
    "\tLaTeX Font Info:    ... okay on input line 391.",
    "\t! Undefined control sequence.",
    String.raw`	l.393     \node[draw] (a) at (0,0) {\nosuchcmd`,
    "\t                                               alpha};",
    "\tThe control sequence at the end of the top line",
    "\t 876426 words of memory out of 5000000",
    " while running `latex -halt-on-error -interaction=nonstopmode job.tex` in directory `./_tmp/1481/`.",
  ].join("\n");
  const v = failureView(detail);
  assert.equal(v.headline, "forester build exited 1");
  assert.equal(v.body, [
    "! Undefined control sequence.",
    String.raw`l.393     \node[draw] (a) at (0,0) {\nosuchcmd`,
    "                                               alpha};",
    "while running `latex -halt-on-error -interaction=nonstopmode job.tex` in directory `./_tmp/1481/`.",
  ].join("\n"));
  assert.equal(v.full, detail);
});
