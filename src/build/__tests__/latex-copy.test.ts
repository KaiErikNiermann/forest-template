/**
 * The LaTeX copy (src/build/latex-copy/): the template builder, the macro
 * finder, the failure classes of the batch check and the page scan it starts from.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCopy } from "../latex-copy/copy";
import { summarize, type Result } from "../latex-copy/check";
import { failureReason } from "../latex-copy/compile";
import { itemsOfPage } from "../latex-copy/collect";
import { expandMacros, macroTable, macrosUsed } from "../latex-copy/macros";
import { isOpenableFile, lineParam, openablePath } from "../latex-copy/routes";
import { figureDocument, formulaDocument, loadedPackages, parseFormula, texLivePackages } from "../latex-copy/template";

const MACROS = String.raw`
% \def\ghost{#{nope}}  (a commented-out definition is not one)
\def\R{#{\mathbb{R}}}
\def\Hom{#{\operatorname{\textrm{Hom}}}}
\def\pair[a][b]{#{(\a, \b)}}
\def\RR{#{\pair{\R}{\R}}}
\def\baire{\notation{009z}{\mathcal{B}\textrm{aire}}}
\def\words[x]{\em{\x}}
`;
const table = macroTable([{ file: "trees/base-macros.tree", text: MACROS }]);

test("the table holds math macros with their file and line, and skips comments and text macros", () => {
  assert.deepEqual([...table.keys()].sort(), ["Hom", "R", "RR", "baire", "pair"]);
  assert.equal(table.get("R")?.line, 3);
  assert.equal(table.get("pair")?.def, String.raw`(#1, #2)`);
  assert.equal(table.get("pair")?.args, 2);
  assert.equal(table.get("baire")?.file, "trees/base-macros.tree");
  assert.equal(table.has("ghost"), false);
  assert.equal(table.has("words"), false);
});

test("a later source wins a name", () => {
  const later = macroTable([
    { file: "a.tree", text: String.raw`\def\R{#{A}}` },
    { file: "b.tree", text: String.raw`\def\R{#{B}}` },
  ]);
  assert.equal(later.get("R")?.def, "B");
  assert.equal(later.get("R")?.file, "b.tree");
});

test("macros used: the source's own first in order of appearance, then the ones their bodies use, each once", () => {
  const used = macrosUsed(String.raw`\Hom(\RR, \R) + \frac{1}{2} + \unknown + \Hom`, table);
  assert.deepEqual(used.map((u) => [u.macro.name, u.direct]), [["Hom", true], ["RR", true], ["R", true], ["pair", false]]);
  assert.deepEqual(macrosUsed(String.raw`\alpha + \frac12`, table), []);
});

test("expanding a macro puts its arguments in and expands the macros inside, as forester would", () => {
  assert.equal(expandMacros(String.raw`\pair{x}{\R}`, table), String.raw`{(x, {\mathbb{R}})}`);
  assert.equal(expandMacros(String.raw`\RR`, table), String.raw`{{({\mathbb{R}}, {\mathbb{R}})}}`);
  assert.equal(expandMacros(String.raw`\pair{x}`, table), String.raw`\pair{x}`, "a use short of its arguments is left as written");
});

test("a formula span is peeled of its delimiters; a macro call is kept whole", () => {
  assert.deepEqual(parseFormula(String.raw`#{ a + b }`, true), { tex: "a + b", display: false, literal: true });
  assert.deepEqual(parseFormula("##{\n  \\int_0^1 f\n}", false), { tex: String.raw`\int_0^1 f`, display: true, literal: true });
  assert.deepEqual(parseFormula(String.raw`\pair{a}{b}`, true), { tex: String.raw`\pair{a}{b}`, display: true, literal: false });
  assert.equal(parseFormula(String.raw`#{a}{b}`, false).literal, false, "the first group's close is not the span's end");
});

test("a formula's document defines the macros it uses and names its packages", () => {
  const formula = parseFormula(String.raw`#{\Hom(\RR, \baire)}`, false);
  const doc = formulaDocument(formula, macrosUsed(formula.tex, table), "trees/x.tree:1-9");
  assert.match(doc, /^% A formula from the notes forest, as a standalone document\.\n% Source: trees\/x\.tree:1-9\n% TeX Live packages needed: amscls, amsfonts, amsmath, mathtools, stmaryrd\n/);
  assert.match(doc, /\\providecommand\{\\Hom\}\{\}\\renewcommand\{\\Hom\}\{\\operatorname\{\\textrm\{Hom\}\}\}/);
  assert.match(doc, /\\providecommand\{\\pair\}\{\}\\renewcommand\{\\pair\}\[2\]\{\(#1, #2\)\}/);
  assert.match(doc, /\\begin\{document\}\n\$\\Hom\(\\RR, \\baire\)\$\n\\end\{document\}/);
  assert.match(doc, /\\renewcommand\{\\baire\}\{\\mathcal\{B\}\\textrm\{aire\}\}/);
});

test("a macro with a bare TeX body is a macro too; one that calls forester is not", () => {
  const bare = macroTable([{ file: "m.tree", text: String.raw`
\def\inv{^{-1}}
\def\Lim[x]{\operatorname{\textrm{lim}}_{\x}}
\def\dem[x]{\strong{\x}}
\def\box[x]{\<html:span>{\x}}
\def\big-symbol[x]{\x}
` }]);
  assert.deepEqual([...bare.keys()].sort(), ["Lim", "inv"]);
  assert.equal(bare.get("inv")?.def, "^{-1}");
  assert.equal(bare.get("Lim")?.def, String.raw`\operatorname{\textrm{lim}}_{#1}`);
});

test("a definition overrides what LaTeX already calls the name, and keeps a trailing control space", () => {
  const trailing = macroTable([{ file: "m.tree", text: String.raw`\def\neq{#{\ \mathrlap{\,/}{=}\ }}` }]);
  const formula = parseFormula(String.raw`#{a \neq b}`, false);
  const doc = formulaDocument(formula, macrosUsed(formula.tex, trailing), "s");
  assert.ok(doc.includes(String.raw`\providecommand{\neq}{}\renewcommand{\neq}{\ \mathrlap{\,/}{=}\ }`), doc);
});

test(String.raw`an environment LaTeX sets as display math is not wrapped in \[ \]; one that needs math mode is`, () => {
  const aligned = formulaDocument(parseFormula(String.raw`##{\begin{align*}a &= b\end{align*}}`, false), [], "s");
  assert.match(aligned, /\\begin\{document\}\n\\begin\{align\*\}a &= b\\end\{align\*\}\n\\end\{document\}/);
  const inner = formulaDocument(parseFormula(String.raw`##{\begin{aligned}a &= b\end{aligned}}`, false), [], "s");
  assert.match(inner, /\\\[\n\\begin\{aligned\}/);
});

test("characters KaTeX draws without LaTeX meaning are declared", () => {
  const doc = formulaDocument(parseFormula(String.raw`#{n \in ℕ \text{ ✓}}`, false), [], "s");
  assert.ok(doc.includes(String.raw`\DeclareUnicodeCharacter{2115}{\ensuremath{\mathbb{N}}}`));
  assert.ok(doc.includes(String.raw`\DeclareUnicodeCharacter{2713}{\ensuremath{\checkmark}}`));
});

test("forester's verbatim markers are dropped, and a KaTeX-only name gets its LaTeX meaning", () => {
  assert.equal(parseFormula("##{\n \\startverb\n a + b\n \\stopverb\n}", false).tex, "a + b");
  const doc = formulaDocument(parseFormula(String.raw`#{\exist x}`, false), [], "s");
  assert.ok(doc.includes(String.raw`\providecommand{\exist}{\exists}`));
  assert.ok(!formulaDocument(parseFormula(String.raw`#{\exists x}`, false), [], "s").includes("providecommand"));
});

test("display math is set as display, and a command needing a package adds it", () => {
  const formula = parseFormula(String.raw`##{\mathscr{L}}`, false);
  const doc = formulaDocument(formula, [], "s");
  assert.match(doc, /\\\[\n\\mathscr\{L\}\n\\\]/);
  assert.match(doc, /\\usepackage\{mathrsfs\}/);
  assert.match(doc, /TeX Live packages needed: .*jknapltx/);
  assert.doesNotMatch(doc, /Macros of the forest/);
});

test("the KaTeX annotation macro is shimmed only when a macro body uses it", () => {
  const withNotation = macroTable([{ file: "m.tree", text: String.raw`\def\notation[id][body]{#{\htmlData{notation=\id}{\body}}}` }]);
  const formula = parseFormula(String.raw`#{\notation{009z}{x}}`, false);
  assert.match(formulaDocument(formula, macrosUsed(formula.tex, withNotation), "s"), /\\providecommand\{\\htmlData\}\[2\]\{#2\}/);
  assert.doesNotMatch(formulaDocument(parseFormula("#{x}", false), [], "s"), /htmlData/);
});

test(String.raw`packages are read from \usepackage lines and TikZ libraries, not from comments`, () => {
  const tex = String.raw`\documentclass[preview,border=2pt]{standalone}
\usepackage[scaled=0.92]{inconsolata}
\usepackage{amsmath, amssymb}   % \usepackage{notthis}
\usepackage{tikz, tikz-cd}
\usetikzlibrary{arrows.meta, spath3}
\usepackage{iftex}`;
  assert.deepEqual(loadedPackages(tex), ["inconsolata", "amsmath", "amssymb", "tikz", "tikz-cd", "iftex", "@library:spath3"]);
  assert.deepEqual(texLivePackages(tex), ["amsfonts", "amsmath", "iftex", "inconsolata", "pgf", "spath3", "standalone", "tikz-cd"]);
});

test("a figure's copy is the compiled document behind a comment naming its packages", () => {
  const compiled = String.raw`\documentclass[preview]{standalone}
\usepackage{tikz}
\begin{document}x\end{document}
`;
  const doc = figureDocument(compiled, "trees/x.tree:5-40");
  assert.ok(doc.endsWith(compiled));
  assert.match(doc, /^% A figure from the notes forest, as a standalone document\.\n% Source: trees\/x\.tree:5-40\n% TeX Live packages needed: pgf, standalone\n/);
  const copy = buildCopy({ kind: "figure", source: String.raw`\texfig!{ \R }`, span: "trees/x.tree:5-40", display: false, compiled, table });
  assert.equal(copy.direct, String.raw`\texfig!{ \R }`);
  assert.deepEqual(copy.macros.map((m) => m.macro.name), ["R"]);
  assert.throws(() => buildCopy({ kind: "figure", source: "", span: "s", display: false, table }), /compiled/);
});

test("a failed compile is named by its first error: the control sequence, the missing file or the message", () => {
  const log = (body: string): string => `This is pdfTeX\n(./job.tex\n${body}\n`;
  assert.equal(failureReason(log("! Undefined control sequence.\nl.7 $a + \\foo\n {x} + \\bar$")).reason, String.raw`Undefined control sequence \foo`);
  assert.equal(failureReason(log("! Undefined control sequence.\n<recently read> \\mathscr\n\nl.9 $\\mathscr\n{L}$")).reason, String.raw`Undefined control sequence \mathscr`);
  assert.equal(failureReason(log("! LaTeX Error: File `tikzmark.sty' not found.\n\nType X")).reason, "missing file tikzmark.sty");
  assert.equal(failureReason(log("! Missing $ inserted.\n<inserted text>")).reason, "Missing $ inserted");
  assert.equal(failureReason("nothing wrong here").reason, "no error in the log");
});

test("the summary counts compiles and failures by class and keeps unreadable spans apart", () => {
  const item = (span: string) => ({ kind: "formula" as const, span, display: false, page: "0001" });
  const results: Result[] = [
    { item: item("a"), status: "compiled", passes: 1 },
    { item: item("b"), status: "failed", reason: "Missing $ inserted", detail: "" },
    { item: item("c"), status: "failed", reason: "Missing $ inserted", detail: "" },
    { item: item("d"), status: "failed", reason: String.raw`Undefined control sequence \x`, detail: "" },
    { item: item("e"), status: "unreadable", reason: "span is outside the file" },
  ];
  const summary = summarize(results);
  assert.equal(summary.compiled, 1);
  assert.equal(summary.failed, 3);
  assert.equal(summary.unreadable, 1);
  assert.equal(summary.rate, 25);
  assert.deepEqual(summary.classes.map((c) => [c.reason, c.count]), [["Missing $ inserted", 2], ["span is outside the file", 1], [String.raw`Undefined control sequence \x`, 1]]);
  assert.equal(summarize([]).rate, 100);
});

test("the page scan finds formulas by span and display, and figures by span and resource hash", () => {
  const hash = "0123456789abcdef0123456789abcdef";
  const html = `<article>
    <span class="tex-src" data-src="trees/a.tree:1-9" data-display="inline"><span class="katex">x</span></span>
    <span class="tex-src" data-src="trees/a.tree:20-40" data-display="block"><span class="katex">y</span></span>
    <figure data-src="trees/a.tree:50-90" class="tex-figure"><img src="/notes/${hash}.svg" class="tex-diagram"></figure>
    <span class="tex-block" data-src="trees/a.tree:100-120"><img src="/notes/${hash}.svg"></span>
    <figure data-src="trees/a.tree:200-220" class="tex-figure"><img src="/elsewhere.png"></figure>
  </article>`;
  const items = itemsOfPage(html, "0001");
  assert.deepEqual(items.map((i) => [i.kind, i.span, i.display, i.hash]), [
    ["formula", "trees/a.tree:1-9", false, undefined],
    ["formula", "trees/a.tree:20-40", true, undefined],
    ["figure", "trees/a.tree:50-90", false, hash],
    ["figure", "trees/a.tree:100-120", false, hash],
  ]);
});

test("the open route's file form takes a tree file or the KaTeX config at a positive line, and nothing else", () => {
  for (const file of ["trees/base-macros.tree", "trees/references/x.tree", "theme/dev/javascript-source/katex-config.ts"]) assert.equal(isOpenableFile(file), true, file);
  for (const file of ["server.ts", "../package.json", "trees/../package.json", "/etc/passwd", "trees/x.txt", String.raw`trees/a\b.tree`, ""]) assert.equal(isOpenableFile(file), false, file);
  assert.equal(openablePath("/root", "trees/a.tree"), "/root/trees/a.tree");
  assert.equal(openablePath("/root", "server.ts"), null);
  assert.deepEqual(["12", "1", "0", "-3", "1.5", "x", "", null].map(lineParam), [12, 1, null, null, null, null, null, null]);
});
