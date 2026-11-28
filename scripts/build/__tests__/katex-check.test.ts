/**
 * katex-check's extraction (scripts/build/stages/katex-check.ts): the formulas
 * of a page's forester XML, read through the renderer's parser, so the check
 * sees exactly the TeX the renderer hands KaTeX. It read the published HTML
 * until build-time math left no `\(…\)` there, and found nothing for weeks.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractPage } from "../stages/katex-check";

const FR = 'xmlns:fr="http://www.forester-notes.org" xmlns:html="http://www.w3.org/1999/xhtml"';
const tex = (display: "inline" | "block", body: string): string => `<fr:tex display="${display}"><![CDATA[${body}]]></fr:tex>`;

test("every formula of a page: title, mainmatter and a transcluded subtree, counted per use, keyed by mode", () => {
  const xml = `<?xml version="1.0"?><fr:tree ${FR} root="false" base-url="/notes/">`
    + `<fr:frontmatter><fr:title text="T">On ${tex("inline", "x^2")}</fr:title></fr:frontmatter>`
    + `<fr:mainmatter><html:p>${tex("inline", "x^2")} and ${tex("inline", String.raw`\notAMacro y`)}</html:p>${tex("block", "x^2")}`
    + `<fr:tree><fr:frontmatter><fr:title text="Sub">Sub</fr:title></fr:frontmatter>`
    + `<fr:mainmatter><html:p>${tex("inline", String.raw`I(p) = \top`)}</html:p></fr:mainmatter></fr:tree>`
    + `</fr:mainmatter></fr:tree>`;
  assert.deepEqual([...extractPage(xml)], [
    ["I x^2", 2],
    [String.raw`I \notAMacro y`, 1],
    ["D x^2", 1],
    [String.raw`I I(p) = \top`, 1],
  ]);
});

test("a page without math has no formulas", () => {
  assert.equal(extractPage(`<?xml version="1.0"?><fr:tree ${FR}><fr:frontmatter></fr:frontmatter><fr:mainmatter><html:p>plain</html:p></fr:mainmatter></fr:tree>`).size, 0);
});
