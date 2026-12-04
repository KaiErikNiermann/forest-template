/**
 * End-to-end renderer tests for the fidelity-critical logic (section numbering,
 * should-number gating, date formatting, ref resolution, footnotes). The full
 * cross-check against xsltproc lives in validate.ts; these guard the subtle
 * rules against regressions. Run: `pnpm exec tsx --test src/build/render/__tests__/`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderForesterXml } from "../render";

const FR = 'xmlns:fr="http://www.forester-notes.org" xmlns:html="http://www.w3.org/1999/xhtml"';
const doc = (frontmatter: string, mainmatter: string, attrs = 'root="false" base-url="/notes/"'): string =>
  `<?xml version="1.0"?><fr:tree ${FR} ${attrs}><fr:frontmatter>${frontmatter}</fr:frontmatter><fr:mainmatter>${mainmatter}</fr:mainmatter></fr:tree>`;

const section = (title: string, taxon: string, body: string, attrs = ""): string =>
  `<fr:tree ${attrs}><fr:frontmatter><fr:title text="${title}">${title}</fr:title><fr:taxon>${taxon}</fr:taxon></fr:frontmatter><fr:mainmatter>${body}</fr:mainmatter></fr:tree>`;

test("date renders as 'Month DD, YYYY' with non-breaking spaces", () => {
  const html = renderForesterXml(doc(
    '<fr:date><fr:year>2025</fr:year><fr:month>11</fr:month><fr:day>25</fr:day></fr:date><fr:title text="T">T</fr:title>',
    "<html:p>hi</html:p>",
  ));
  assert.match(html, /November 25, 2025/);
});

test("two numbered sibling sections number 1. and 2.", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>',
    section("Alpha", "Section", "<html:p>a</html:p>") + section("Beta", "Section", "<html:p>b</html:p>"),
  ));
  // taxon spans carry "Section 1." / "Section 2." (nbsp between taxon and number).
  assert.match(html, /Section 1\. <\/span>Alpha/);
  assert.match(html, /Section 2\. <\/span>Beta/);
});

test("a lone subsection is implicitly unnumbered", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>',
    section("Only", "Lemma", "<html:p>x</html:p>"),
  ));
  // taxon present but no number (no nbsp-number after taxon), suffix ". " applied.
  assert.match(html, /<span class="taxon">Lemma\. <\/span>Only/);
  assert.doesNotMatch(html, /Lemma 1/);
});

test("ref resolves to an on-page anchor when the uri is transcluded", () => {
  const target = `<fr:tree><fr:frontmatter><fr:title text="Tgt">Tgt</fr:title><fr:taxon>Def</fr:taxon><fr:uri>U1</fr:uri></fr:frontmatter><fr:mainmatter><html:p>def</html:p></fr:mainmatter></fr:tree>`;
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>',
    `${target}<html:p>see <fr:ref uri="U1" taxon="Def" href="/notes/x/">x</fr:ref></html:p>`,
  ));
  // on-page ref → href="#<id>", and it shows the target's taxon.
  assert.match(html, /<a class="link local" href="#n\d+">Def/);
});

test("ref falls back to external href when the uri is not on the page", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>',
    '<html:p><fr:ref uri="U9" taxon="Def" href="/notes/elsewhere/">x</fr:ref></html:p>',
  ));
  assert.match(html, /<a class="link local" href="\/notes\/elsewhere\/">/);
});

test("footnote emits an inline marker and a backmatter-less endnote in its tree", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>',
    '<html:p>text<fr:footnote><html:p>the note</html:p></fr:footnote></html:p>',
  ));
  assert.match(html, /class="footnote-ref"/);
  assert.match(html, /class="footnotes"/);
  assert.match(html, /the note/);
});

// --- margin comments (\comment) ---------------------------------------------

const comment = (anchored: string, note: string): string =>
  `<html:span class="comment"><html:span class="comment-anchored">${anchored}</html:span><html:span class="comment-note">${note}</html:span></html:span>`;

test(String.raw`a \comment renders an inline underlined anchor and collects the note into the aside`, () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title>',
    `<html:p>The claim ${comment("holds", "only for odd primes")} here.</html:p>`,
  ));
  assert.match(html, /<span class="comment-anchor" id="cmt-anchor-n\d+" data-comment="n\d+"[^>]*>holds<\/span>/);
  assert.match(html, /<aside class="comments"[^>]*><div class="comment-card" id="cmt-n\d+" data-comment="n\d+">only for odd primes/);
});

test("the comment note is NOT rendered inline in the prose", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title>',
    `<html:p>X ${comment("anchored", "SECRETNOTE")} Y</html:p>`,
  ));
  const prose = html.slice(0, html.indexOf('<aside class="comments"'));
  assert.doesNotMatch(prose, /SECRETNOTE/);
});

test("comments attach to the tree that declares them (child, not parent)", () => {
  const child =
    '<fr:tree><fr:frontmatter><fr:title text="C">C</fr:title></fr:frontmatter>' +
    `<fr:mainmatter><html:p>${comment("a", "childnote")}</html:p></fr:mainmatter></fr:tree>`;
  const html = renderForesterXml(doc('<fr:title text="Root">Root</fr:title>', child + "<html:p>root</html:p>"));
  assert.equal((html.match(/class="comments"/g) ?? []).length, 1); // only the child's aside
});

test("formulas are rendered at build time: KaTeX HTML, no TeX delimiters left for the browser", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="T">T</fr:title>',
    String.raw`<html:p><fr:tex display="inline"><![CDATA[x^2]]></fr:tex></html:p><fr:tex display="block"><![CDATA[\cf{y}]]></fr:tex>`,
  ));
  assert.match(html, /<span class="katex">/, "inline math is KaTeX's HTML");
  assert.match(html, /<span class="katex-display">/, "block math is KaTeX's display HTML");
  assert.match(html, /<annotation encoding="application\/x-tex">x\^2<\/annotation>/, "the source rides along as MathML annotation");
  assert.match(html, /<span class="mord texttt">y<\/span>/, String.raw`the forest's KaTeX macros apply (\cf is \texttt)`);
  assert.doesNotMatch(html, /\\\(|\\\[/, String.raw`no \( or \[ is left in the page`);
});

test("a formula KaTeX cannot parse renders as KaTeX's inline error, not as a thrown build", () => {
  const html = renderForesterXml(doc('<fr:title text="T">T</fr:title>', String.raw`<html:p><fr:tex display="inline"><![CDATA[\frac{a}]]></fr:tex></html:p>`));
  assert.match(html, /class="katex-error"/);
});

test("links wrap nested text descendants in anchors", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="T">T</fr:title>',
    '<html:p><fr:link href="/n/" title="N" type="local"><html:em>word</html:em></fr:link></html:p>',
  ));
  assert.match(html, /<span class="link local"><em><a href="\/n\/"[^>]*>word<\/a><\/em><\/span>/);
});

test("a formula inside a link sits in an anchor to the link's target", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="T">T</fr:title>',
    '<html:p><fr:link href="/n/" title="N" type="local">see <fr:tex display="inline"><![CDATA[x^2]]></fr:tex> now</fr:link></html:p>',
  ));
  assert.match(html, /<a href="\/n\/"[^>]*>(<span class="katex">|<span[^>]*>\s*<span class="katex">)/);
  assert.match(html, /<a href="\/n\/"[^>]*>see <\/a>/);
});

// --- artifacts --------------------------------------------------------------
// `\route-asset` isn't available in fixtures; its flattened meta value is just the
// resolved URL, so write the URL directly as the artifact-file meta body.

test("artifact section renders a download row from an artifact-file meta", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>' +
    '<fr:meta name="artifact-file:p1.png">/notes/abc123.png</fr:meta>',
    "<html:p>body</html:p>",
  ));
  assert.match(html, /class="artifacts"/);
  assert.match(html, /class="artifact-row"/);
  assert.match(html, /<a class="artifact-download" href="\/notes\/abc123\.png" download="p1\.png"/);
  assert.match(html, />p1\.png</);
});

test("artifacts group into folders by their key path", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>' +
    '<fr:meta name="artifact-file:drafts/s1/p1.png">/a/x.png</fr:meta>' +
    '<fr:meta name="artifact-file:drafts/s1/p2.png">/a/y.png</fr:meta>',
    "<html:p>b</html:p>",
  ));
  assert.match(html, /class="artifact-folder-group"/);
  assert.match(html, />drafts</);
  assert.match(html, />s1</);
  assert.match(html, />p1\.png</);
  assert.match(html, />p2\.png</);
});

test("artifact-note becomes a tap-to-reveal note body beneath the file row", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>' +
    '<fr:meta name="artifact-file:p1.png">/a/x.png</fr:meta>' +
    '<fr:meta name="artifact-note:p1.png">Pen sketch of the argument.</fr:meta>',
    "<html:p>b</html:p>",
  ));
  // The file becomes a <details> with a "note" disclosure in its head and the
  // note text in the revealed body (its own space, not inline on the row).
  assert.match(html, /<details class="artifact-entry">/);
  assert.match(html, /<span class="artifact-note-hint">note<\/span>/);
  assert.match(html, /class="artifact-note-body">Pen sketch of the argument\./);
});

test("an attachment with no note stays a plain single-line row (no details)", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>' +
    '<fr:meta name="artifact-file:p1.png">/a/x.png</fr:meta>',
    "<html:p>b</html:p>",
  ));
  assert.match(html, /<div class="artifact-head"><span class="artifact-icon"/);
  assert.doesNotMatch(html, /artifact-entry|artifact-note-hint|artifact-note-body/);
});

test("inline artifact ref resolves to a numbered marker linking the artifact anchor", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>' +
    '<fr:meta name="artifact-file:p1.png">/a/x.png</fr:meta>',
    '<html:p>see <fr:link href="#artifact:p1.png">↗</fr:link></html:p>',
  ));
  assert.match(html, /<sup class="artifact-ref"[^>]*><a href="#n\d+"[^>]*>1<\/a><\/sup>/);
  assert.match(html, /<li class="artifact-row" id="n\d+"/);
});

test("unknown artifact key renders an error marker; normal #fragment links pass through", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>',
    '<html:p><fr:link href="#artifact:missing.png">x</fr:link>' +
    ' and <fr:link href="#elsewhere">y</fr:link></html:p>',
  ));
  assert.match(html, /\[artifact\?:missing\.png\]/);
  assert.match(html, /href="#elsewhere"[^>]*>y</);
});

test("artifacts attach to the tree that declares them (child, not parent)", () => {
  const child =
    '<fr:tree><fr:frontmatter><fr:title text="C">C</fr:title>' +
    '<fr:meta name="artifact-file:c.png">/a/c.png</fr:meta></fr:frontmatter>' +
    '<fr:mainmatter><html:p>c</html:p></fr:mainmatter></fr:tree>';
  const html = renderForesterXml(doc('<fr:title text="Root">Root</fr:title>', child + "<html:p>root</html:p>"));
  assert.equal((html.match(/class="artifacts"/g) ?? []).length, 1);
});

// --- artifact embeds (\embed → figure.artifact-embed) -----------------------

const embed = (opts: string, target: string, caption = ""): string =>
  `<html:figure class="artifact-embed" data-embed="${target}" data-opts="${opts}"><html:figcaption>${caption}</html:figcaption></html:figure>`;

test("local image embed renders a figure+img with the resolved url and caption", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title><fr:meta name="artifact-file:fig.png">/notes/abc.png</fr:meta>',
    embed("image", "#artifact:fig.png", "A square."),
  ));
  assert.match(html, /<figure class="embed embed-image" data-style-id="fig\.png"/);
  assert.match(html, /<img src="\/notes\/abc\.png"/);
  assert.match(html, /<figcaption>A square\.<\/figcaption>/);
});

test("image embed flags set img width and figure align", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title><fr:meta name="artifact-file:fig.png">/notes/abc.png</fr:meta>',
    embed("image width=60% align=center", "#artifact:fig.png"),
  ));
  assert.doesNotMatch(html, /<figure[^>]* style=/);                                             // no inline style on the figure
  assert.match(html, /<img src="\/notes\/abc\.png"[^>]*style="width:60%;margin-inline:auto;"/); // width + align on the img
});

test("external-url image embed renders without needing an attachment", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title>',
    embed("image", "https://ex.org/d.svg"),
  ));
  assert.match(html, /<img src="https:\/\/ex\.org\/d\.svg"/);
  assert.doesNotMatch(html, /class="artifacts"/); // external is not an attachment
});

test("code embed emits a pending placeholder with url, mode and language from extension", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title><fr:meta name="artifact-file:main.py">/notes/def.py</fr:meta>',
    embed("code", "#artifact:main.py"),
  ));
  assert.match(html, /<figure class="embed embed-text embed-pending" data-embed-url="\/notes\/def\.py" data-embed-mode="code" data-embed-lang="python">/);
});

test("raw embed emits a pending placeholder in raw mode", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title><fr:meta name="artifact-file:log.txt">/notes/ghi.txt</fr:meta>',
    embed("raw", "#artifact:log.txt"),
  ));
  assert.match(html, /data-embed-mode="raw" data-embed-lang="plaintext"/);
});

test("sourced attachment shows its source in the embed caption and the panel row", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title>' +
    '<fr:meta name="artifact-file:fig.png">/notes/abc.png</fr:meta>' +
    '<fr:meta name="artifact-source:fig.png">Smith 2020</fr:meta>',
    embed("image", "#artifact:fig.png", "Lifted figure."),
  ));
  assert.match(html, /<span class="embed-source">Smith 2020<\/span>/);          // in the caption
  assert.match(html, /<span class="artifact-source">from Smith 2020<\/span>/);  // in the attachments row
});

test("unknown embed key and external text embed render error markers", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title>',
    embed("image", "#artifact:missing.png") + embed("code", "https://ex.org/x.py"),
  ));
  assert.match(html, /\[embed\?:missing\.png\]/);
  assert.match(html, /\[embed code: needs a local #artifact: target\]/);
});

// --- styled tables & figures (\meta{style:<id>}) ----------------------------

const table = (rows: string): string => `<html:table class="data-table">${rows}</html:table>`;
const TBL =
  '<html:tr><html:th>A</html:th><html:th>B</html:th></html:tr>' +
  '<html:tr><html:td>1</html:td><html:td>2</html:td></html:tr>';

test("an un-styled data-table gets a stable content-hash data-style-id", () => {
  const a = renderForesterXml(doc('<fr:title text="R">R</fr:title>', table(TBL)));
  const b = renderForesterXml(doc('<fr:title text="R2">R2</fr:title>', table(TBL)));
  const idA = a.match(/<table class="data-table" data-style-id="(tbl-[a-z0-9]+)"/)?.[1];
  const idB = b.match(/data-style-id="(tbl-[a-z0-9]+)"/)?.[1];
  assert.ok(idA, "table has a tbl- id");
  assert.equal(idA, idB, "same content → same id");
  // different shape → different id
  const c = renderForesterXml(doc('<fr:title text="R">R</fr:title>',
    table('<html:tr><html:th>A</html:th></html:tr><html:tr><html:td>1</html:td></html:tr>')));
  assert.notEqual(idA, c.match(/data-style-id="(tbl-[a-z0-9]+)"/)?.[1]);
});

test("a data-table sits in a focusable scroll box", () => {
  const html = renderForesterXml(doc('<fr:title text="R">R</fr:title>', table(TBL)));
  assert.match(html, /<div class="table-scroll" tabindex="0"><table class="data-table"/);
});

test("only data cells long enough to wrap are marked data-wrap", () => {
  const long = "a sentence long enough that it has to wrap";
  const html = renderForesterXml(doc('<fr:title text="R">R</fr:title>', table(
    `<html:tr><html:th>${long}</html:th><html:th>B</html:th></html:tr>` +
    `<html:tr><html:td>${long}</html:td><html:td>✓</html:td></html:tr>`,
  )));
  assert.equal(html.match(/data-wrap="text"/g)?.length, 1, "one long td, header cells excluded");
  assert.match(html, new RegExp(`<td data-wrap="text">${long}</td>`));
  assert.match(html, /<td>✓<\/td>/);
});

test("a style meta applies align + width + a colgroup to its table", () => {
  // derive the id first, then style it
  const probe = renderForesterXml(doc('<fr:title text="R">R</fr:title>', table(TBL)));
  const id = probe.match(/data-style-id="(tbl-[a-z0-9]+)"/)![1]!;
  const html = renderForesterXml(doc(
    `<fr:title text="R">R</fr:title><fr:meta name="style:${id}">align=left cols=120,80</fr:meta>`,
    table(TBL),
  ));
  assert.match(html, /<table[^>]*style="margin-right:auto;margin-left:0;table-layout:fixed;width:200px;"/);
  assert.match(html, /<colgroup><col style="width:120px;"><col style="width:80px;"><\/colgroup>/);
});

test("a style meta styles a table owned by a nested subtree", () => {
  // The dev UI keys writes off the page URL, so the meta lands on the page's
  // frontmatter even when the block lives in an inline \subtree — the lookup
  // has to climb to find it.
  const probe = renderForesterXml(doc('<fr:title text="R">R</fr:title>',
    section("S", "Definition", table(TBL))));
  const id = probe.match(/data-style-id="(tbl-[a-z0-9]+)"/)![1]!;
  const html = renderForesterXml(doc(
    `<fr:title text="R">R</fr:title><fr:meta name="style:${id}">cols=120,80</fr:meta>`,
    section("S", "Definition", table(TBL)),
  ));
  assert.match(html, /<colgroup><col style="width:120px;"><col style="width:80px;"><\/colgroup>/);
  assert.match(html, /<table[^>]*style="table-layout:fixed;width:200px;"/);
});

test("a focused subtree page picks its style off the parent in the Context section", () => {
  // On /notes/<subtree>/ the styled block's tree IS the document root, so there
  // is no ancestor to climb to: the file tree whose frontmatter carries the meta
  // appears only further down, transcluded into the page's Context. The lookup
  // falls back to any declaration in the document, so both copies get styled.
  const probe = renderForesterXml(doc('<fr:title text="S">S</fr:title>', table(TBL)));
  const id = probe.match(/data-style-id="(tbl-[a-z0-9]+)"/)![1]!;
  const context =
    `<fr:tree><fr:frontmatter><fr:title text="Parent">Parent</fr:title>` +
    `<fr:meta name="style:${id}">cols=120,80</fr:meta></fr:frontmatter>` +
    `<fr:mainmatter>${table(TBL)}</fr:mainmatter></fr:tree>`;
  const html = renderForesterXml(doc('<fr:title text="S">S</fr:title>', table(TBL) + context));
  const styled = html.match(/<colgroup><col style="width:120px;"><col style="width:80px;"><\/colgroup>/g);
  assert.equal(styled?.length, 2);
});

test("a style meta on a figure overrides its inline embed flags", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title>' +
    '<fr:meta name="artifact-file:fig.png">/notes/abc.png</fr:meta>' +
    '<fr:meta name="style:fig.png">align=right width=40</fr:meta>',
    embed("image width=90 align=center", "#artifact:fig.png"),
  ));
  // align=right + width=40 both win, both on the img
  assert.match(html, /<img src="\/notes\/abc\.png"[^>]*style="width:40%;margin-left:auto;margin-right:0;"/);
});

// --- scalable LaTeX figures (\texfig / \ltexfig → figure.tex-figure) --------

const resource = (body: string, src = "/notes/deadbeef.svg"): string =>
  `<fr:resource hash="deadbeef"><fr:resource-content><html:img src="${src}" /></fr:resource-content>` +
  String.raw`<fr:resource-source type="latex" part="preamble">\usepackage{tikz}</fr:resource-source>` +
  `<fr:resource-source type="latex" part="body">${body}</fr:resource-source></fr:resource>`;
const texfig = (body: string): string => `<html:figure>${resource(body)}</html:figure>`;
const ltexfig = (body: string, url = "https://q.uiver.app/#q=x"): string =>
  `<html:figure><html:a href="${url}" target="_blank" class="quiver-link">${resource(body)}</html:a></html:figure>`;
const TIKZ = String.raw`\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}`;
const figId = (html: string): string => html.match(/data-style-id="(fig-[a-z\d]+)"/)![1]!;

test("a LaTeX figure gets a body-derived data-style-id and its img the tex-diagram class", () => {
  const html = renderForesterXml(doc('<fr:title text="R">R</fr:title>', texfig(TIKZ)));
  assert.match(html, /<figure class="tex-figure" data-style-id="fig-[a-z\d]+"/);
  assert.match(html, /<img src="\/notes\/deadbeef\.svg" class="tex-diagram">/);
  // A different diagram is a different id.
  const other = renderForesterXml(doc('<fr:title text="R">R</fr:title>',
    texfig(String.raw`\begin{tikzpicture}\draw (0,0) circle (1);\end{tikzpicture}`)));
  assert.notEqual(figId(html), figId(other));
});

test("the figure id ignores comments, whitespace and the preamble", () => {
  // Reflowing a tikzpicture or annotating it must not orphan its saved width;
  // neither may a \usepackage line landing in the shared preamble.
  const plain = renderForesterXml(doc('<fr:title text="R">R</fr:title>', texfig(TIKZ)));
  const fussed = renderForesterXml(doc('<fr:title text="R">R</fr:title>', texfig(
    "  % the diagonal\n  \\begin{tikzpicture}\\draw (0,0) -- (1,1);\n  \\end{tikzpicture}  ")));
  assert.equal(figId(plain), figId(fussed));
  const repreambled = renderForesterXml(doc('<fr:title text="R">R</fr:title>',
    texfig(TIKZ).replace(String.raw`\usepackage{tikz}`, String.raw`\usepackage{tikz}\usetikzlibrary{calc}`)));
  assert.equal(figId(plain), figId(repreambled));
});

test("a style meta scales a LaTeX figure's img by width, leaving the height to CSS", () => {
  const id = figId(renderForesterXml(doc('<fr:title text="R">R</fr:title>', texfig(TIKZ))));
  const html = renderForesterXml(doc(
    `<fr:title text="R">R</fr:title><fr:meta name="style:${id}">width=65</fr:meta>`,
    texfig(TIKZ),
  ));
  assert.match(html, /<img src="\/notes\/deadbeef\.svg" class="tex-diagram" style="width:65%;">/);
  assert.match(html, /data-style="width=65"/);   // seeds the dev UI's state
  assert.doesNotMatch(html, /<figure[^>]* style=/); // the figure itself stays unstyled
});

test("a scaled quiver figure sizes the anchor and lets the img fill it", () => {
  // The anchor is an inline-block, so a percentage on the img would resolve
  // against the anchor's shrink-wrapped (intrinsic) width, not the text column.
  const id = figId(renderForesterXml(doc('<fr:title text="R">R</fr:title>', ltexfig(TIKZ))));
  const html = renderForesterXml(doc(
    `<fr:title text="R">R</fr:title><fr:meta name="style:${id}">width=50</fr:meta>`,
    ltexfig(TIKZ),
  ));
  assert.match(html, /<a href="[^"]*" target="_blank" class="quiver-link" style="width:50%;">/);
  assert.match(html, /<img src="\/notes\/deadbeef\.svg" class="tex-diagram" style="width:100%;">/);
});

test("an unstyled LaTeX figure carries no inline width at all", () => {
  const html = renderForesterXml(doc('<fr:title text="R">R</fr:title>', texfig(TIKZ)));
  assert.doesNotMatch(html, /style="width:/);
  assert.doesNotMatch(html, /data-style=/);
});

test("html:pre keeps its CDATA text (a Markdown code block)", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="T">T</fr:title>',
    "<html:pre><![CDATA[let x = 1 < 2;\n  y]]></html:pre>",
  ));
  assert.match(html, /<pre>let x = 1 (&#x3C;|&lt;) 2;\n {2}y<\/pre>/);
});

test("html:pre around elements still drops inter-tag whitespace", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="T">T</fr:title>',
    "<html:pre>\n  <html:code>a</html:code>\n</html:pre>",
  ));
  assert.match(html, /<pre><code>a<\/code><\/pre>/);
});

test("a subtree's source span reaches its section as data-src", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>',
    '<fr:tree show-metadata="false" fr:src="trees/x.tree:10-80"><fr:frontmatter><fr:title text="Sub">Sub</fr:title></fr:frontmatter><fr:mainmatter><html:p>in</html:p></fr:mainmatter></fr:tree>',
  ));
  assert.match(html, /<section lang="en" class="block hide-metadata" data-src="trees\/x\.tree:10-80">/);
  // The page's own section names no span.
  assert.doesNotMatch(html.slice(0, html.indexOf("data-src")), /<section[^>]*data-src/);
});

test("a link's source span reaches the page as data-src", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>',
    '<html:p><fr:link href="https://example.org" type="external" fr:src="trees/x.tree:3-30">t</fr:link></html:p>',
  ));
  assert.match(html, /<span class="link external" data-src="trees\/x\.tree:3-30">/);
});

test("source spans reach the page as data-src, and each formula is wrapped with its span", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>',
    String.raw`<html:p fr:src="trees/x.tree:10-40">a <fr:tex display="inline" fr:src="trees/x.tree:13-19"><![CDATA[a+b]]></fr:tex></html:p>`
      + String.raw`<fr:tex display="block"><![CDATA[c]]></fr:tex>`,
  ));
  assert.match(html, /<p data-src="trees\/x\.tree:10-40">/);
  assert.match(html, /<span class="tex-src" data-src="trees\/x\.tree:13-19" data-display="inline"><span class="katex">/);
  assert.doesNotMatch(html, /fr:src/, "the XML spelling never reaches HTML");
  assert.match(html, /<span class="katex-display">/, "a formula without a span is rendered too");
  assert.doesNotMatch(html, /tex-src[^>]*><span class="katex-display"/, "and has no wrapper");
});

test("a drawing of its own is a block with its call's span; inside a figure only the figure has it", () => {
  const spanned = (body: string): string => resource(body).replace('<fr:resource hash="deadbeef">', '<fr:resource hash="deadbeef" fr:src="trees/x.tree:50-90">');
  const bare = renderForesterXml(doc('<fr:title text="R">R</fr:title>', spanned(TIKZ)));
  assert.match(bare, /<span class="tex-block" data-src="trees\/x\.tree:50-90"><img src="\/notes\/deadbeef\.svg" class="tex-diagram"><\/span>/);
  const inFigure = renderForesterXml(doc('<fr:title text="R">R</fr:title>', `<html:figure fr:src="trees/x.tree:50-90">${spanned(TIKZ)}</html:figure>`));
  assert.equal(inFigure.match(/data-src="trees\/x\.tree:50-90"/g)?.length, 1);
  assert.match(inFigure, /<figure data-src="trees\/x\.tree:50-90" class="tex-figure"/);
  // Without a span (an older compiler), the drawing renders as before.
  assert.doesNotMatch(renderForesterXml(doc('<fr:title text="R">R</fr:title>', resource(TIKZ))), /tex-block/);
});

test("a code block's body loses its edge newlines and common indent at build time", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="R">R</fr:title>',
    '<html:pre class="code-block language-lean">\n  <html:code class="language-lean">\n  def f :=\n    1\n</html:code>\n</html:pre>',
  ));
  assert.match(html, /<pre class="code-block language-lean"><code class="language-lean">def f :=\n {2}1<\/code><\/pre>/);
});

test("footnotes, comment anchors and artifact markers carry their call's source span", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="Root">Root</fr:title>'
      + '<fr:meta name="artifact-file:p1.png">/notes/abc123.png</fr:meta>',
    '<html:p><fr:footnote fr:src="trees/x.tree:5-20">n</fr:footnote>'
      + '<html:span class="comment" fr:src="trees/x.tree:21-40"><html:span class="comment-anchored">a</html:span><html:span class="comment-note">b</html:span></html:span>'
      + '<fr:link href="#artifact:p1.png" type="external" fr:src="trees/x.tree:41-70">x</fr:link></html:p>',
  ));
  assert.match(html, /<span class="footnote" data-src="trees\/x\.tree:5-20">/);
  assert.match(html, /class="comment-anchor"[^>]*data-src="trees\/x\.tree:21-40"/);
  assert.match(html, /<sup class="artifact-ref" id="[^"]+" data-src="trees\/x\.tree:41-70">/);
});

// --- loose inline content (render/loose.ts, TASK-52) ---------------------------

test("a run of loose inline content in a tree's body is one p.loose spanning the run; blocks stay as they are", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="T">T</fr:title>',
    '<html:strong fr:src="trees/x.tree:10-40">Consider <fr:tex display="inline" fr:src="trees/x.tree:30-38"><![CDATA[A]]></fr:tex></html:strong>\n'
      + '<fr:tex display="inline" fr:src="trees/x.tree:41-47"><![CDATA[x]]></fr:tex>\n\n'
      + '<html:ol fr:src="trees/x.tree:49-70"><html:li fr:src="trees/x.tree:55-68">i</html:li></html:ol>\n'
      + '<html:em fr:src="trees/x.tree:72-80">second</html:em>\n',
  ));
  assert.match(html, /<p class="loose" data-src="trees\/x\.tree:10-47"><strong data-src="trees\/x\.tree:10-40">Consider /);
  assert.match(html, /<p class="loose" data-src="trees\/x\.tree:72-80"><em data-src="trees\/x\.tree:72-80">second<\/em><\/p>/);
  // The list is not wrapped, and white space between runs and blocks stays outside the paragraphs.
  assert.match(html, /<\/p>\n\n<ol data-src="trees\/x\.tree:49-70">/);
  assert.equal((html.match(/class="loose"/g) ?? []).length, 2);
});

test("a body of blocks only, and a paragraph's own inline content, get no p.loose", () => {
  const html = renderForesterXml(doc(
    '<fr:title text="T">T</fr:title>',
    '<html:p fr:src="trees/x.tree:1-20">a <html:strong>b</html:strong></html:p>\n<fr:tex display="block"><![CDATA[y]]></fr:tex>',
  ));
  assert.doesNotMatch(html, /loose/);
});

test("a run whose edges name no source is a paragraph without a span", () => {
  const html = renderForesterXml(doc('<fr:title text="T">T</fr:title>', "<html:strong>no span</html:strong>"));
  assert.match(html, /<p class="loose"><strong>no span<\/strong><\/p>/);
});
