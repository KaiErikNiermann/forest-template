/** The KaTeX before/after comparison (src/katex-diff/compare.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";
import katex from "katex";
import { compareRenderings, differingStretch, renderFormula, unprefixClasses, type Rendering } from "../katex-diff/compare";

const rendering = (html: string, error: string | null = null): Rendering => ({ html, error, diagnostics: [] });

test("the 0.18 class prefix comes off the classes it was added to, and only those", () => {
  assert.equal(
    unprefixClasses('<span class="katex-base"><span class="katex-strut katex-html mord">'),
    '<span class="base"><span class="strut katex-html mord">',
  );
  assert.equal(unprefixClasses('<span class="katex-display katex-mathml">x</span>'), '<span class="katex-display katex-mathml">x</span>');
});

test("an unchanged formula is identical; a prefix change alone is prefix-only", () => {
  assert.equal(compareRenderings(rendering("<a/>"), rendering("<a/>")).verdict, "identical");
  assert.equal(compareRenderings(rendering('<i class="base"/>'), rendering('<i class="katex-base"/>')).verdict, "prefix-only");
});

test("other markup differences are bucketed by their changed stretch, digits folded", () => {
  const one = compareRenderings(rendering('<i style="height:1.5em">x</i>'), rendering('<i style="height:2.5em">x</i>'));
  const other = compareRenderings(rendering('<i style="height:3em">x</i>'), rendering('<i style="height:4em">x</i>'));
  assert.equal(one.verdict, "markup");
  assert.equal(one.signature, other.signature);
});

test("an error appearing, going away or changing its message is told apart", () => {
  assert.equal(compareRenderings(rendering("a"), rendering("b", "boom")).verdict, "error-new");
  assert.equal(compareRenderings(rendering("a", "boom"), rendering("b")).verdict, "error-gone");
  assert.equal(compareRenderings(rendering("a", "one"), rendering("a", "two")).verdict, "error-message");
});

test("the differing stretch is what lies between the common ends", () => {
  assert.deepEqual(differingStretch("aaXbb", "aaYYbb", 1), ["aXb", "aYYb"]);
});

test("a formula renders under the build's settings: htmlData is trusted, other html is not, errors are kept", () => {
  const api = { version: katex.version, renderToString: katex.renderToString.bind(katex) };
  const marked = renderFormula(api, { tex: String.raw`\htmlData{notation=x}{a}`, display: false, pages: [] });
  assert.match(marked.html, /data-notation="x"/);
  assert.equal(marked.error, null);
  const styled = renderFormula(api, { tex: String.raw`\htmlStyle{color:red}{a}`, display: false, pages: [] });
  // Untrusted, KaTeX shows the command as inert error-coloured text instead of applying it.
  assert.match(styled.html, /style="color:#cc0000;">\\htmlStyle/);
  const broken = renderFormula(api, { tex: String.raw`\frac{`, display: false, pages: [] });
  assert.notEqual(broken.error, null);
  assert.match(broken.html, /katex-error/);
});
