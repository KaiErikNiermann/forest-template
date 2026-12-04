/**
 * The notation registry's popover bodies: a formula in a definition's first
 * paragraph reaches `notation.json` as markup the popover can inject, never as
 * escaped text. Run: `pnpm exec tsx --test src/build/__tests__/notation-registry.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderContent } from "../render/content";
import { buildIndex } from "../render/index-pass";
import { parseTree } from "../render/parse";
import { html } from "../stages/notation-registry";

const XML =
  '<?xml version="1.0"?><fr:tree xmlns:fr="http://www.forester-notes.org" xmlns:html="http://www.w3.org/1999/xhtml" root="false" base-url="/notes/">'
  + '<fr:frontmatter><fr:title text="T">T</fr:title></fr:frontmatter>'
  + String.raw`<fr:mainmatter><html:p>marks a definition: <fr:tex display="inline"><![CDATA[a \triangleq b]]></fr:tex> done</html:p></fr:mainmatter></fr:tree>`;

test("a formula in a popover body is KaTeX markup, not escaped text", () => {
  const root = parseTree(XML);
  const para = root.mainmatter.find((n) => n.type === "html" && n.tag === "p");
  assert.ok(para);
  const body = html(renderContent([para], { baseUrl: "/notes/", index: buildIndex(root), inBackmatter: false, currentTree: root }));
  assert.match(body, /<span class="katex">/);
  assert.doesNotMatch(body, /&lt;span/);
});
