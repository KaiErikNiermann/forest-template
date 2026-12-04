import assert from "node:assert/strict";
import { test } from "node:test";
import { edgesFromXml, occurrencesInXml } from "../graph/xml-edges";

const NS = 'xmlns:fr="http://www.forester-notes.org" xmlns:html="http://www.w3.org/1999/xhtml"';

const frontmatter = (addr: string | null, title = "T"): string =>
  `<fr:frontmatter>${addr === null ? "" : `<fr:display-uri>${addr}</fr:display-uri>`}<fr:title text="${title}">${title}</fr:title></fr:frontmatter>`;

const link = (addr: string, src: string | null, inner = "x"): string =>
  `<fr:link href="/notes/${addr}/" display-uri="${addr}" type="local"${src === null ? "" : ` fr:src="${src}"`}>${inner}</fr:link>`;

const page = (body: string, back = "", title = frontmatter("A")): string =>
  `<fr:tree ${NS}>${title}<fr:mainmatter>${body}</fr:mainmatter><fr:backmatter>${back}</fr:backmatter></fr:tree>`;

const all = (id: string): boolean => ["A", "B", "C", "S"].includes(id);
const keys = (xml: string, owner = "A"): string[] =>
  occurrencesInXml(owner, xml, all).map((o) => `${o.source}>${o.target}:${o.type}`);

test("a local link is a ref edge from the page that contains it", () => {
  assert.deepEqual(keys(page(`<html:p>see ${link("B", "trees/A.tree:1-9")}</html:p>`)), ["A>B:ref"]);
});

test("a link to itself, to a non-node and an external link are no edges", () => {
  const body = `${link("A", "trees/A.tree:1-2")}${link("Z", "trees/A.tree:3-4")}<fr:link href="https://x.org" type="external" fr:src="trees/A.tree:5-6">x</fr:link>`;
  assert.deepEqual(keys(page(body)), []);
});

test("the backmatter is generated from other pages and is not read", () => {
  assert.deepEqual(keys(page("", link("B", null))), []);
});

test("a transclusion is a transclude edge, and its content belongs to the transcluded tree", () => {
  const nested = `<fr:tree fr:src="trees/A.tree:10-27">${frontmatter("B")}<fr:mainmatter><html:p fr:src="trees/B.tree:0-5">${link("C", "trees/B.tree:1-3")}</html:p></fr:mainmatter></fr:tree>`;
  assert.deepEqual(keys(page(nested)), ["A>B:transclude"]);
});

test("an inline subtree with an address is not a transclusion, and its links are its own", () => {
  const nested = `<fr:tree fr:src="trees/A.tree:10-80">${frontmatter("S")}<fr:mainmatter><html:p fr:src="trees/A.tree:30-50">${link("C", "trees/A.tree:31-35")}</html:p></fr:mainmatter></fr:tree>`;
  assert.deepEqual(keys(page(nested)), []);
  assert.deepEqual(keys(page(`<html:p>${link("B", "trees/S.tree:1-2")}</html:p>`, "", frontmatter("S")), "S"), ["S>B:ref"]);
});

test("an anonymous subtree is part of the page that holds it", () => {
  const nested = `<fr:tree fr:src="trees/A.tree:10-80">${frontmatter(null)}<fr:mainmatter><html:p fr:src="trees/A.tree:30-50">${link("C", "trees/A.tree:31-35")}</html:p></fr:mainmatter></fr:tree>`;
  assert.deepEqual(keys(page(nested)), ["A>C:ref"]);
});

test("a tree a query materialised, which has no fr:src, is not a transclusion", () => {
  const nested = `<fr:tree>${frontmatter("B")}<fr:mainmatter /></fr:tree>`;
  assert.deepEqual(keys(page(nested)), []);
});

test("the parent link in a subtree's title is not an edge, nor is a link inside an ancestor's title", () => {
  const title = `<fr:frontmatter><fr:display-uri>A</fr:display-uri><fr:title text="B > T">${link("B", null, `B and ${link("C", "trees/B.tree:1-5")}`)} &gt; own ${link("C", "trees/A.tree:7-9")}</fr:title></fr:frontmatter>`;
  assert.deepEqual(keys(page("", "", title)), ["A>C:ref"]);
});

test("a ref's number inside its link is not a second reference", () => {
  const body = `<html:p>${link("B", "trees/A.tree:1-9", '<fr:contextual-number uri="https://x/B/" display-uri="B" />')}</html:p>`;
  assert.deepEqual(keys(page(body)), ["A>B:ref"]);
});

test("repeats collapse into a weight and the output is sorted", async () => {
  const xml = page(`<html:p>${link("C", "trees/A.tree:1-2")}${link("B", "trees/A.tree:3-4")}${link("C", "trees/A.tree:5-6")}</html:p>`);
  const edges = await edgesFromXml(["A", "B", "C"], (id) => Promise.resolve(id === "A" ? xml : null));
  assert.deepEqual(edges, [
    { source: "A", target: "B", type: "ref", weight: 1 },
    { source: "A", target: "C", type: "ref", weight: 2 },
  ]);
});
