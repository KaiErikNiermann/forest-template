/** Forester diagnostics read as places (src/dev/build-diagnostics.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { byteOffsetOf, diagnosticsIn, lineBefore, lineOfOffset, locateContext, sameFile, texErrorsIn, unclosedOpener } from "../dev/build-diagnostics";

const DETAIL = [
  "subprocess failed (exit 1): forester build --no-theme --persist-tex forest.toml",
  " ￫ info[using_default_option]",
  " ￭ Configuration option forest.latex.max_latex_passes is not set. Using default value.",
  "",
  " ￫ error[parse_error]",
  " ￭ trees/0007.tree",
  String.raw` 15 |     Ip) = \top`,
  '            ^ syntax error, unexpected ")"',
].join("\n");

test("a parse error is a place: file, line, the caret's column and the message; notices are not", () => {
  assert.deepEqual(diagnosticsIn(DETAIL), [{
    kind: "error", code: "parse_error", file: "trees/0007.tree", line: 15, column: 6, message: 'syntax error, unexpected ")"',
  }]);
});

test("an error with no file or line is not placed", () => {
  assert.deepEqual(diagnosticsIn(" ￫ error[unbound]\n ￭ something went wrong somewhere"), []);
  assert.deepEqual(diagnosticsIn("stage threw: nope"), []);
});

test("an absolute path names the page's relative file", () => {
  assert.ok(sameFile("/home/x/notes/trees/0007.tree", "trees/0007.tree"));
  assert.ok(sameFile("trees/0007.tree", "trees/0007.tree"));
  assert.ok(!sameFile("trees/10007.tree", "trees/0007.tree"));
});

test("a line and column become a UTF-8 byte offset, as spans count", () => {
  const text = "\\p{café}\n\\p{x}\n";
  assert.equal(byteOffsetOf(text, 1, 0), 0);
  assert.equal(byteOffsetOf(text, 2, 0), new TextEncoder().encode("\\p{café}\n").length);
  assert.equal(byteOffsetOf(text, 2, 3), new TextEncoder().encode("\\p{café}\n\\p{").length);
  assert.equal(byteOffsetOf(text, 9, 0), null);
});

test("a line of the failed file maps back to the line of the built file it comes from", () => {
  const before = "a\nb\n\\p{Short.}\nc\n";
  // Changed in place: the changed line is the old one.
  assert.equal(lineBefore(before, "a\nb\n\\p{Short. ]}\nc\n", 3), 3);
  // Lines added above move the rest down; unchanged lines map back by the shift.
  assert.equal(lineBefore(before, "x\ny\na\nb\n\\p{Short.}\nc\n", 5), 3);
  assert.equal(lineBefore(before, "x\ny\na\nb\n\\p{Short. ]}\nc\n", 5), 3);
  // An added line maps to where it was put in.
  assert.equal(lineBefore(before, "a\nb\nNEW\n\\p{Short.}\nc\n", 3), 3);
  assert.equal(lineBefore(before, before, 4), 4);
});

test("an edited line maps to the removed line most like it, even when a line diff pairs it otherwise", () => {
  const before = "a\nb\n\\p{Short.}\n\nc\n";
  // A paragraph added above, a blank line, then the edited one: the diff pairs the old line with the new paragraph.
  const after = "a\nb\n\\p{An added line.}\n\n\\p{Short. ]}\n\nc\n";
  assert.equal(lineBefore(before, after, 5), 3);
  // A line like nothing removed maps to where it was put in.
  assert.equal(lineBefore(before, "a\nb\nzzz\n\\p{Short.}\n\nc\n", 3), 3);
});

const LATEX = [
  "subprocess failed (exit 1): forester build --no-theme --persist-tex forest.toml",
  " ￫ info[using_default_option]",
  "\tLaTeX Font Info:    ... okay on input line 391.",
  "\t)",
  "\t! Undefined control sequence.",
  String.raw`	l.393     \node[draw] (a) at (0,0) {\nosuchcmd`,
  "\t                                               alpha};",
  "\tThe control sequence at the end of the top line",
  "\tNo pages of output.",
  " while running `latex -halt-on-error -interaction=nonstopmode job.tex` in directory `./_tmp/1481/`.",
].join("\n");

test("a LaTeX failure's error is its ! message and the l.N line TeX shows it on", () => {
  assert.deepEqual(texErrorsIn(LATEX), [{ message: "Undefined control sequence.", context: String.raw`\node[draw] (a) at (0,0) {\nosuchcmd` }]);
  assert.deepEqual(texErrorsIn(String.raw`	! Undefined control sequence.` + "\n" + String.raw`	l.198 ...{infrules}\inferrule{A}{\nosuchcmd B}\end`), [
    { message: "Undefined control sequence.", context: String.raw`{infrules}\inferrule{A}{\nosuchcmd B}\end` },
  ]);
  assert.deepEqual(texErrorsIn(DETAIL), []);
});

test("TeX's context is found in the tree by its longest piece that occurs once, around the wrapper's text", () => {
  const tree = String.raw`\p{x}` + "\n" + String.raw`\infrule!{\inferrule{A}{\nosuchcmd B}}` + "\n" + String.raw`\p{y}` + "\n";
  const at = locateContext(tree, String.raw`{infrules}\inferrule{A}{\nosuchcmd B}\end`);
  assert.equal(at, tree.indexOf(String.raw`\inferrule{A}`));
  assert.equal(lineOfOffset(tree, at), 2);
  // In two places: ambiguous, not placed.
  assert.equal(locateContext(`${tree}${tree}`, String.raw`\inferrule{A}{\nosuchcmd B}`), null);
  assert.equal(locateContext(tree, "nothing like it here at all"), null);
});

test("an unterminated group is found where it opens, raw groups by forester's own rule", () => {
  const raw = String.raw`\p{a}` + "\n" + String.raw`\align!{x &= \frac{1 \\ y &= 2}` + "\n" + String.raw`\p{b}` + "\n";
  assert.equal(unclosedOpener(raw, 'syntax error, unexpected "unterminated raw group"'), raw.indexOf("!{"));
  // A closed raw group before it, holding a "!{" of its own body, is skipped.
  const two = String.raw`\texfig!{ a!{b} }` + "\n" + raw;
  assert.equal(unclosedOpener(two, "unterminated raw group"), two.indexOf("!{", two.indexOf(String.raw`\align`)));
  const brace = String.raw`\p{a}` + "\n" + String.raw`\p{open \em{x}` + "\n" + String.raw`\p{c}` + "\n";
  assert.equal(unclosedOpener(brace, "unexpected end of input"), brace.indexOf(String.raw`\p{open`) + 2);
  // As forester 5.0 words an unclosed brace: the empty token of the end.
  assert.equal(unclosedOpener(brace, 'syntax error, unexpected ""'), brace.indexOf(String.raw`\p{open`) + 2);
  assert.equal(unclosedOpener(brace, 'unexpected "]"'), null);
});
