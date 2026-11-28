import assert from "node:assert/strict";
import { test } from "node:test";
import { editorMacros } from "../editor-macros";
import {
  formatMathSource,
  formatSourceSpan,
  isEditableSourceFile,
  mathSourceProblem,
  mergeTexEdit,
  parseMathSource,
  parseSourceSpan,
  shiftSpan,
  spliceSource,
} from "../source-span";

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

test("a span round-trips, and a colon in the file name is kept", () => {
  assert.deepEqual(parseSourceSpan("trees/0008.tree:57-63"), { file: "trees/0008.tree", start: 57, end: 63 });
  assert.deepEqual(parseSourceSpan("trees/a:b.tree:1-2"), { file: "trees/a:b.tree", start: 1, end: 2 });
  assert.equal(formatSourceSpan({ file: "trees/x.tree", start: 3, end: 9 }), "trees/x.tree:3-9");
});

test("malformed spans are rejected", () => {
  for (const bad of ["", "trees/x.tree", "trees/x.tree:9-3", "trees/x.tree:a-b", ":1-2", "trees/x.tree:1-"]) {
    assert.equal(parseSourceSpan(bad), null, bad);
  }
});

test("only plain .tree paths under trees/ are editable", () => {
  assert.equal(isEditableSourceFile("trees/0008.tree"), true);
  assert.equal(isEditableSourceFile("trees/references/sep-propositions.tree"), true);
  for (const bad of ["../trees/x.tree", "trees/../server.ts", "/etc/x.tree", "trees/x.md", String.raw`trees\x.tree`, "trees/./x.tree", "server.ts"]) {
    assert.equal(isEditableSourceFile(bad), false, bad);
  }
});

test("spans after an edit shift by the change in length; spans it cuts into are dropped", () => {
  const edit = { file: "trees/x.tree", start: 10, oldEnd: 20, newEnd: 25 };
  const at = (start: number, end: number) => ({ file: "trees/x.tree", start, end });
  assert.deepEqual(shiftSpan(at(0, 10), edit), at(0, 10), "before");
  assert.deepEqual(shiftSpan(at(20, 30), edit), at(25, 35), "after");
  assert.deepEqual(shiftSpan(at(5, 40), edit), at(5, 45), "enclosing");
  assert.deepEqual(shiftSpan(at(10, 20), edit), at(10, 25), "the edited span itself");
  assert.equal(shiftSpan(at(15, 30), edit), null, "overlapping");
  assert.deepEqual(shiftSpan({ ...at(20, 30), file: "trees/y.tree" }, edit), { ...at(20, 30), file: "trees/y.tree" }, "other file");
});

test("a splice replaces the named bytes and reports the edit in bytes", () => {
  // é is two bytes in UTF-8, so byte and character offsets differ after it.
  const src = bytes(String.raw`\p{é #{a+b} c}`);
  const start = bytes(String.raw`\p{é `).length;
  const span = { file: "trees/x.tree", start, end: start + "#{a+b}".length };
  const result = spliceSource(src, span, "#{a+b}", String.raw`#{\frac{a}{b}}`);
  assert.ok(result.ok);
  assert.equal(text(result.source), String.raw`\p{é #{\frac{a}{b}} c}`);
  assert.deepEqual(result.edit, { file: "trees/x.tree", start, oldEnd: span.end, newEnd: start + bytes(String.raw`#{\frac{a}{b}}`).length });
});

test("a splice refuses text that has changed since the page was built", () => {
  const src = bytes("#{x} and #{y}");
  const result = spliceSource(src, { file: "trees/x.tree", start: 0, end: 4 }, "#{z}", "#{w}");
  assert.deepEqual(result, { ok: false, reason: "stale", current: "#{x}" });
  assert.deepEqual(spliceSource(src, { file: "trees/x.tree", start: 0, end: 99 }, "", ""), { ok: false, reason: "out-of-range" });
});

test("formula source splits into delimiters, layout and TeX, and rebuilds around a new body", () => {
  const display = parseMathSource("##{\n  \\int_0^1 f\n}");
  assert.deepEqual(display, { open: "##{", lead: "\n  ", body: String.raw`\int_0^1 f`, trail: "\n" });
  assert.equal(formatMathSource(display, String.raw`\int_0^2 g`), "##{\n  \\int_0^2 g\n}");
  assert.deepEqual(parseMathSource(String.raw`#{\brc{x}}`), { open: "#{", lead: "", body: String.raw`\brc{x}`, trail: "" });
  assert.deepEqual(parseMathSource("#{ }"), { open: "#{", lead: " ", body: "", trail: "" });
});

test("text that is not one literal formula is not math source", () => {
  for (const notMath of [String.raw`\sq{z}`, "#{a} #{b}", "#{a", "x#{a}"]) assert.equal(parseMathSource(notMath), null, notMath);
});

test("TeX that forester cannot hold in math is refused with a reason", () => {
  assert.equal(mathSourceProblem(String.raw`\frac{a}{b} \% x`), null);
  assert.match(mathSourceProblem(String.raw`\sin\!x`) ?? "", /negative thin space/);
  assert.match(mathSourceProblem("a % b") ?? "", /comment/);
  assert.match(mathSourceProblem(String.raw`\placeholder{}`) ?? "", /placeholder/);
  assert.match(mathSourceProblem("{a") ?? "", /unbalanced/);
  assert.match(mathSourceProblem("a}") ?? "", /unbalanced/);
});

test("math macros become MathLive macros that keep their call; markup macros are left out", () => {
  const table = editorMacros([String.raw`
\def\prn[x]{#{{\mathopen{}\left(\x\right)\mathclose{}}}}
\def\baire{\notation{009z}{\mathcal{B}\textrm{aire}}}
\def\dem[body]{\strong{\body}}
\def\big-symbol[sym]{#{\sym}}
% \def\commented{#{x}}
`]);
  assert.deepEqual(table["prn"], { def: String.raw`{\mathopen{}\left(#1\right)\mathclose{}}`, args: 1, expand: false, captureSelection: true });
  assert.deepEqual(table["baire"], { def: String.raw`\mathcal{B}\textrm{aire}`, args: 0, expand: false, captureSelection: true });
  assert.equal(table["notation"]?.args, 2);
  assert.equal(table["dem"], undefined, "markup macro");
  assert.equal(table["big-symbol"], undefined, "not a control word");
  assert.equal(table["commented"], undefined, "commented out");
});

test("an edit keeps the author's spacing everywhere it did not reach", () => {
  // Both seen in the browser: MathLive re-serialises the whole formula.
  assert.equal(mergeTexEdit(String.raw`\baire \cup x^2`, String.raw`\baire\cup x^2+y`), String.raw`\baire \cup x^2+y`);
  assert.equal(
    mergeTexEdit(String.raw`\int_0^1 f(x)\,dx = \frac{1}{2}`, String.raw`\int_0^1f(x)\,dx=\frac{1}{2}+c`),
    String.raw`\int_0^1 f(x)\,dx = \frac{1}{2}+c`,
  );
});

test("a merge deletes and replaces tokens, and never runs a control word into a letter", () => {
  assert.equal(mergeTexEdit("a + b + c", "a+c"), "a + c");
  assert.equal(mergeTexEdit(String.raw`\alpha + \beta`, String.raw`\alpha+\gamma`), String.raw`\alpha + \gamma`);
  assert.equal(mergeTexEdit(String.raw`\cup y`, String.raw`\cup x`), String.raw`\cup x`);
  assert.equal(mergeTexEdit(String.raw`x`, String.raw`\cup x`), String.raw`\cup x`);
  assert.equal(mergeTexEdit("", "x^2"), "x^2");
  assert.equal(mergeTexEdit("x^2", ""), "");
});
