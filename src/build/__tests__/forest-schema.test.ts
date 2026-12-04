/**
 * The forest's content rules (src/build/prose/forest-schema.ts): each
 * container rule with a planted child it must accept and one it must refuse,
 * fixtures that never move, and edits on real forester parses of small trees,
 * including the ordered-list case (numbering follows source order, so a
 * reordered \ol must come out in the new order with no number written).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { findNode, type AstNode } from "../prose/ast";
import { move } from "../prose/editor";
import { FIXTURES, FOREST_SCHEMA as S, forestSchema } from "../prose/forest-schema";
import { allows, ruleOf } from "../prose/schema";
import { hasForester, parseWithForester } from "./forester-syntax";

/** For each container: a child it must accept and one it must refuse. */
const PLANTED: Record<string, { readonly valid: readonly string[]; readonly invalid: readonly string[] }> = {
  "#root": { valid: ["p", "ul", "subtree", "#math-display", "texfig", "title"], invalid: ["#text", "em", "li", "td"] },
  subtree: { valid: ["p", "table", "proof", "taxon"], invalid: ["#text", "strong", "li", "tr"] },
  p: { valid: ["#text", "em", "#math-inline", "cite", "#group"], invalid: ["p", "ul", "#math-display", "li", "hr"] },
  "#loose": { valid: ["strong", "em", "#math-inline", "code", "#group"], invalid: ["p", "ul", "#math-display", "li", "subtree"] },
  ul: { valid: ["li"], invalid: ["p", "#text", "ul", "codeblock"] },
  ol: { valid: ["li"], invalid: ["p", "#text", "ol", "#math-display"] },
  li: { valid: ["#text", "em", "p", "ul", "#math-display", "codeblock"], invalid: ["li", "td", "tr"] },
  blockquote: { valid: ["#text", "p", "ol"], invalid: ["li", "td"] },
  sidenote: { valid: ["#text", "p", "ul", "#math-display"], invalid: ["li", "td", "col"] },
  solution: { valid: ["p", "#text", "ol"], invalid: ["li", "th"] },
  proof: { valid: ["p", "#math-display"], invalid: ["li", "tr"] },
  cols: { valid: ["col"], invalid: ["p", "#text", "cols", "li"] },
  "cols-ratio": { valid: ["col"], invalid: ["p", "#text", "cols-ratio"] },
  col: { valid: ["p", "ul", "#math-display", "blockquote"], invalid: ["#text", "em", "cols", "cols-ratio", "col", "li"] },
  table: { valid: ["tr"], invalid: ["td", "p", "#text"] },
  tr: { valid: ["td", "th"], invalid: ["tr", "p", "#text"] },
  td: { valid: ["#text", "strong", "#math-inline"], invalid: ["p", "ul", "#math-display"] },
  th: { valid: ["#text", "em"], invalid: ["p", "table"] },
  em: { valid: ["#text", "strong"], invalid: ["p", "li"] },
  strong: { valid: ["#text", "em"], invalid: ["p", "ul"] },
};

test("every container rule accepts its planted children and refuses the others", () => {
  const containers = Object.entries(S.kinds).filter(([, r]) => r.contains !== null).map(([k]) => k);
  assert.deepEqual(containers.filter((k) => !(k in PLANTED) && !["nowrap", "footnote", "mark", "dem"].includes(k)), [], "every container has planted cases");
  for (const [parent, { valid, invalid }] of Object.entries(PLANTED)) {
    for (const child of valid) assert.ok(allows(S, parent, child), `${parent} accepts ${child}`);
    for (const child of invalid) assert.ok(!allows(S, parent, child), `${parent} refuses ${child}`);
  }
});

test("fixtures and unknown kinds never move; opaque blocks move whole", () => {
  for (const kind of [...FIXTURES, "some-new-macro"]) assert.equal(ruleOf(S, kind).movable, false, `${kind} is fixed`);
  for (const kind of ["codeblock", "twoslash", "texfig", "#math-display", "hr"]) {
    assert.ok(ruleOf(S, kind).movable && ruleOf(S, kind).contains === null, `${kind} moves whole and is never opened`);
  }
});

// --- on forester's own parse --------------------------------------------------

/** Parse sources with forester, as the editor does. */
const parseAll = (sources: readonly string[]): AstNode[] => parseWithForester(S, sources, "forest-schema");

const textOf = (src: string, n: AstNode): string => src.slice(n.range.start, n.range.end);

const LIST = String.raw`\title{T}
\import{base-macros}

\ol{
  \li{first}
  \li{second #{x^2}}
  \li{third}
}
`;

test("reordering an ordered list keeps every item once, in the new order, with no number written", { skip: !hasForester }, () => {
  const [ast] = parseAll([LIST]);
  const ol = ast!.children.find((c) => c.kind === "ol")!;
  const result = move(S, ast!, LIST, ol.children[2]!.id, ol.id, 0);
  assert.ok(result.ok);
  assert.equal(result.source, LIST.replace("  \\li{first}\n  \\li{second #{x^2}}\n  \\li{third}", "  \\li{third}\n  \\li{first}\n  \\li{second #{x^2}}"));
  const [after] = parseAll([result.source]);
  const items = after!.children.find((c) => c.kind === "ol")!.children;
  assert.deepEqual(items.map((li) => textOf(result.source, li)), [String.raw`\li{third}`, String.raw`\li{first}`, String.raw`\li{second #{x^2}}`]);
  assert.doesNotMatch(result.source, /value=|start=|\d+\./, "numbers come from position, never from the source");
});

test("fixtures in a real parse refuse to move, and imports keep their backslash", { skip: !hasForester }, () => {
  const [ast] = parseAll([LIST]);
  const title = ast!.children.find((c) => c.kind === "title")!;
  const imp = ast!.children.find((c) => c.kind === "#import")!;
  assert.equal(textOf(LIST, imp), String.raw`\import{base-macros}`);
  assert.equal(move(S, ast!, LIST, title.id, ast!.id, ast!.children.length).ok, false);
  assert.equal(move(S, ast!, LIST, imp.id, ast!.id, 0).ok, false);
  // Nothing goes above the header: the first place for content is after \import.
  const ol = ast!.children.find((c) => c.kind === "ol")!;
  for (const index of [0, 1]) assert.equal(move(S, ast!, LIST, ol.id, ast!.id, index).ok, false, `not at ${index}, inside the header`);
});

const SECTION = String.raw`\title{T}

\p{Intro with é and 𝔸.}

\subtree[x-1]{
  \taxon{Note}
  \title{Inner}

  \p{One.}
}

\texfig!{
  \begin{tikzpicture} \node {}; \end{tikzpicture}
}
`;

test("blocks move into and out of a subtree, and a raw-group figure moves whole", { skip: !hasForester }, () => {
  const [ast] = parseAll([SECTION]);
  const sub = ast!.children.find((c) => c.kind === "subtree")!;
  const fig = ast!.children.find((c) => c.kind === "texfig")!;
  assert.ok(textOf(SECTION, fig).endsWith("\\end{tikzpicture}\n}"), "the raw body belongs to the figure");
  assert.deepEqual(sub.children.map((c) => c.kind), ["taxon", "title", "p"]);
  assert.equal(move(S, ast!, SECTION, fig.id, sub.id, 1).ok, false, "not between the subtree's taxon and title");
  const into = move(S, ast!, SECTION, fig.id, sub.id, sub.children.length);
  assert.ok(into.ok);
  const [after] = parseAll([into.source]);
  const sub2 = after!.children.find((c) => c.kind === "subtree")!;
  assert.deepEqual(sub2.children.map((c) => c.kind), ["taxon", "title", "p", "texfig"]);
  assert.ok(textOf(into.source, sub2.children[3]!).includes("\n    \\begin{tikzpicture}"), "re-indented one level in");
  const back = move(S, after!, into.source, sub2.children[3]!.id, after!.id, after!.children.length);
  assert.ok(back.ok && back.source === SECTION, "and back, byte for byte");
  assert.equal(findNode(after!, sub2.id)?.kind, "subtree");
});

test(String.raw`a square group after a command's braced argument is not its argument: the link after \strong{…} is its own node`, { skip: !hasForester }, () => {
  const src = String.raw`\p{\strong{}[[blocks]]Short. \subtree[x]{\p{y}}}` + "\n";
  const root = parseWithForester(S, [src], "squares-after-braces")[0]!;
  const p = root.children[0]!;
  const spans = p.children.map((c) => `${c.kind} ${src.slice(c.range.start, c.range.end)}`);
  assert.deepEqual(spans.slice(0, 3), [String.raw`strong \strong{}`, "#group [[blocks]]", "#text Short."]);
  // Before the braces, a square group is still the command's (the subtree's address).
  assert.ok(spans.some((s) => s.startsWith(String.raw`subtree \subtree[x]{`)), spans.join(" | "));
});

test("a macro's rule comes from the role on its signature, and a primitive's cannot be overridden by one", () => {
  const schema = forestSchema([
    String.raw`%! sig \aside(body: content) : block @inline @block`,
    String.raw`%! sig \pair(body: content) : block half{2}`,
    String.raw`%! sig \half(body: content) : item @block -pair`,
    String.raw`%! sig \badge(label: content) : inline`,
    String.raw`%! sig \plain(x: content)`,
    String.raw`%! sig \p(body: content) : inline`,
  ].join("\n"));
  assert.deepEqual(ruleOf(schema, "aside"), { flow: "block", movable: true, contains: ["@inline", "@block"] });
  assert.deepEqual(ruleOf(schema, "pair"), { flow: "block", movable: true, contains: ["half"], exactly: { half: 2 } });
  assert.deepEqual(ruleOf(schema, "half"), { flow: "none", movable: true, contains: ["@block"], excludes: ["pair"] });
  assert.deepEqual(ruleOf(schema, "badge"), { flow: "inline", movable: false, contains: null });
  // No role: the fallback, an unmovable opaque fixture, as for a macro with no signature at all.
  assert.deepEqual(ruleOf(schema, "plain"), schema.fallback);
  assert.deepEqual(ruleOf(schema, "p"), ruleOf(S, "p"));
  assert.ok(allows(schema, "#root", "aside") && allows(schema, "aside", "p") && !allows(schema, "half", "pair"));
});

/** Every kind the 2026-11-26 survey classified by hand, before the macros took their rules from their roles. */
const SURVEYED = [
  "sidenote", "solution", "proof", "cols", "cols-ratio", "col", "table", "tr", "td", "th", "hr", "codeblock", "twoslash",
  "infrule", "texfig", "ltexfig", "texmath", "align", "algo", "grammar", "d3", "d3p", "d3inline", "verso", "embed",
  "nowrap", "mark", "dem", "cite", "cf", "C", "comment", "symdef", "symref",
] as const;

test("every macro the survey classified has a role in trees/base-macros.tree", () => {
  const missing = SURVEYED.filter((kind) => !(kind in S.kinds));
  assert.deepEqual(missing, []);
});
