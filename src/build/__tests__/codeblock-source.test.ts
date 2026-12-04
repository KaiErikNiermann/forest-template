import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { codeBlockProblem, formatCodeBlock, parseCodeBlock, placeBody, shownBody } from "../prose/codeblock-source";

const call = "\\codeblock{python}{\ndef f(x):\n    return {x: 1}  # a <tag> & \\{\n}";

test("a call splits into language, gap and body, and formats back to the same bytes", () => {
  const parsed = parseCodeBlock(call);
  assert.deepEqual(parsed, { macro: "codeblock", lang: "python", gap: "", body: "\ndef f(x):\n    return {x: 1}  # a <tag> & \\{\n" });
  assert.equal(formatCodeBlock(parsed), call);
});

test("spacing between the arguments and a raw marker are kept", () => {
  for (const text of [String.raw`\codeblock{ lean } {x}`, String.raw`\codeblock{lean}!{ 100% }`, "\\codeblock{lean}\n  {\n}", String.raw`\codeblock{text}{}`]) {
    assert.equal(formatCodeBlock(parseCodeBlock(text)!), text);
  }
});

test("anything but exactly one call is not a code block", () => {
  for (const text of [String.raw`\codeblock{a}`, String.raw`\codeblock{a}{b} tail`, String.raw`\p{x}`, String.raw`\codeblock{a}{unclosed`, String.raw`x\codeblock{a}{b}`]) {
    assert.equal(parseCodeBlock(text), null, text);
  }
});

test("a body that would end the call early, or comment its line out, is refused", () => {
  const before = parseCodeBlock(call)!;
  assert.equal(codeBlockProblem(before, { ...before, body: "ok {}" }), null);
  assert.match(codeBlockProblem(before, { ...before, body: "a } b" })!, /braces/);
  assert.match(codeBlockProblem(before, { ...before, body: "a \\" })!, /braces/);
  assert.match(codeBlockProblem(before, { ...before, body: "x = 5 % 2" })!, /%/);
  assert.equal(codeBlockProblem(before, { ...before, body: String.raw`x = 5 \% 2` }), null);
  assert.equal(codeBlockProblem({ ...before, gap: "!" }, { ...before, gap: "!", body: "x = 5 % 2" }), null);
  assert.equal(codeBlockProblem(parseCodeBlock(String.raw`\codeblock{c}{a % b}`)!, parseCodeBlock(String.raw`\codeblock{c}{a % b c}`)!), null);
  assert.match(codeBlockProblem(before, { ...before, lang: "" })!, /language/);
});

test("a Twoslash call is a code block too, and switching the macro changes only its name", () => {
  const twoslash = String.raw`\twoslash{ts}!{
const answer: number = 42; // 100% {kept}
}`;
  const parsed = parseCodeBlock(twoslash)!;
  assert.equal(parsed.macro, "twoslash");
  assert.equal(formatCodeBlock(parsed), twoslash);
  const plain = formatCodeBlock({ ...parsed, macro: "codeblock" });
  assert.equal(plain, twoslash.replace(String.raw`\twoslash`, String.raw`\codeblock`));
  assert.deepEqual({ ...parseCodeBlock(plain)!, macro: "twoslash" }, parsed, "lang, gap and body survive the round trip byte for byte");
  assert.equal(formatCodeBlock({ ...parseCodeBlock(plain)!, macro: "twoslash" }), twoslash);
  assert.equal(parseCodeBlock(String.raw`\twoslashed{ts}{x}`), null);
});

test("the body is shown as the page draws it, and an edit goes back in the source's own layout", () => {
  const body = "\n      /-- doc -/\n      def map {α : Type*}\n          (f : α → β) := ...\n    ";
  assert.equal(shownBody(body), "/-- doc -/\ndef map {α : Type*}\n    (f : α → β) := ...");
  // Unchanged: byte for byte, whatever the layout.
  for (const b of [body, "x", " x ", "\n\n  a\n\n", "{a}\n  b\n", "\tx\n\ty\n"]) assert.equal(placeBody(b, shownBody(b)), b);
  // Edited: the same opening break, indent and closing line.
  assert.equal(placeBody(body, "/-- doc -/\ndef map\n\n    (f) := ..."), "\n      /-- doc -/\n      def map\n\n          (f) := ...\n    ");
  assert.equal(placeBody("\tx\n\ty", "x\nz"), "\tx\n\tz");
  // One line stays one line; one line grown to several opens and closes on lines of their own.
  assert.equal(placeBody("x", "y"), "y");
  assert.equal(placeBody("x", "y\nz"), "\ny\nz\n");
});

test("what is shown of a placed body is what was typed, whatever the source's layout", () => {
  // Bodies and edits drawn from the characters that decide layout: spaces, tabs, line breaks and text.
  const text = fc.array(fc.constantFrom(" ", "  ", "\t", "\n", "a", "bc", "{}"), { maxLength: 14 }).map((parts) => parts.join(""));
  fc.assert(fc.property(text, text, (original, typed) => {
    const edit = shownBody(typed);
    assert.equal(shownBody(placeBody(original, edit)), edit);
  }), { numRuns: 2000 });
});
