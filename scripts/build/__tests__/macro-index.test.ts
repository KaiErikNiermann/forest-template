/**
 * Tests for the handrolled-macro detector (macro-index.ts).
 *
 * The GOLDEN FIXTURE below is the cross-repo contract: the extension's mirror at
 * vscode-forester/src/language/macro-index.ts must produce identical JSON for the same
 * input. Keep the two in step — change one, change both.
 *
 * What is frozen, precisely: `buildInverseIndex`'s entries and `findHandrolls`'
 * findings, offsets included. What is NOT frozen is host-side discovery — this repo
 * reads only trees/base-macros.tree, the extension walks the `\import` closure, and
 * those legitimately yield different macro sets.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allowedByPragma,
  buildInverseIndex,
  findHandrolls,
  lineOf,
  type Handroll,
  type MacroEntry,
} from "../macro-index";

// ── golden fixture (frozen — mirrored in the extension) ──────────────────────
const GOLDEN_MACROS = String.raw`
\def\N{\notation{009A}{\mathbb{N}}}
\def\defeq{\notation{sym-defeq}{\triangleq}}
\def\Hom{#{\operatorname{\textrm{Hom}}}}
\def\Lim[arg1]{\operatorname{\textrm{lim}}_{\arg1}}
\def\tick{#{'}}
\def\brc[x]{#{{\mathopen{}\left\{\x\right\}\mathclose{}}}}
\def\EX{\notation{sym-ex}{\mathbb{E}}}
\def\E{#{\mathbb{E}}}
% Usage: \def\phantom{\notation{009z}{\mathcal{B}\textrm{aire}}}
`;

const GOLDEN_INDEX: readonly (readonly [string, MacroEntry])[] = [
  [
    String.raw`\mathbb{N}`,
    { macro: "N", alternatives: [], expansion: String.raw`\mathbb{N}`, notation: "009A" },
  ],
  [
    String.raw`\triangleq`,
    { macro: "defeq", alternatives: [], expansion: String.raw`\triangleq`, notation: "sym-defeq" },
  ],
  [
    String.raw`\operatorname{\textrm{Hom}}`,
    {
      macro: "Hom",
      alternatives: [],
      expansion: String.raw`\operatorname{\textrm{Hom}}`,
      notation: null,
    },
  ],
  [
    String.raw`\mathbb{E}`,
    { macro: "EX", alternatives: ["E"], expansion: String.raw`\mathbb{E}`, notation: "sym-ex" },
  ],
];

// Offsets are part of the contract, so this string must stay byte-identical too.
const GOLDEN_TREE = "\\p{a #{\\mathbb{N}} b}\n\\p{##{ x \\triangleq \\mathbb{N} }}\n";

const GOLDEN_HITS: readonly Handroll[] = [
  {
    startOffset: 7,
    endOffset: 17,
    macro: "N",
    alternatives: [],
    expansion: String.raw`\mathbb{N}`,
    notation: "009A",
  },
  {
    startOffset: 31,
    endOffset: 41,
    macro: "defeq",
    alternatives: [],
    expansion: String.raw`\triangleq`,
    notation: "sym-defeq",
  },
  {
    startOffset: 42,
    endOffset: 52,
    macro: "N",
    alternatives: [],
    expansion: String.raw`\mathbb{N}`,
    notation: "009A",
  },
];

test("golden fixture: definitions invert to the frozen index (cross-repo contract)", () => {
  assert.deepEqual([...buildInverseIndex(GOLDEN_MACROS)], GOLDEN_INDEX);
});

test("golden fixture: the tree yields the frozen findings (cross-repo contract)", () => {
  assert.deepEqual(findHandrolls(GOLDEN_TREE, buildInverseIndex(GOLDEN_MACROS)), GOLDEN_HITS);
});

test("argument macros are excluded — their expansions have holes", () => {
  const index = buildInverseIndex(GOLDEN_MACROS);
  assert.equal([...index.values()].some((e) => e.macro === "Lim"), false);
  assert.equal([...index.values()].some((e) => e.macro === "brc"), false);
});

test("indistinctive expansions are excluded", () => {
  // \tick expands to `'` — no backslash, far under the length floor.
  assert.equal(
    [...buildInverseIndex(GOLDEN_MACROS).values()].some((e) => e.macro === "tick"),
    false,
  );
});

test(String.raw`a commented-out \def is documentation, not a definition`, () => {
  const index = buildInverseIndex(GOLDEN_MACROS);
  assert.equal([...index.values()].some((e) => e.macro === "phantom"), false);
});

test("colliding expansions record alternatives instead of guessing", () => {
  const entry = [...buildInverseIndex(GOLDEN_MACROS).values()].find((e) => e.macro === "EX");
  assert.deepEqual(entry?.alternatives, ["E"]);
});

test("a control space is not merged into the command after it", () => {
  // \def\neq{#{\ \mathrlap{\,/}{=}\ }} must not key on `\\mathrlap…`, which is a line
  // break followed by a garbage csname.
  const index = buildInverseIndex(String.raw`\def\neq{#{\ \mathrlap{\,/}{=}\ }}`);
  const key = [...index.keys()][0] ?? "";
  assert.equal(key.includes(String.raw`\\mathrlap`), false, `control space merged: ${key}`);
  assert.equal(key.startsWith(String.raw`\ `), true, `control space lost: ${key}`);
});

test("raw !{…} groups are never scanned", () => {
  assert.deepEqual(
    findHandrolls(String.raw`\texfig!{ #{\mathbb{N}} }`, buildInverseIndex(GOLDEN_MACROS)),
    [],
  );
});

test("comment lines are never scanned", () => {
  assert.deepEqual(findHandrolls(String.raw`% see #{\mathbb{N}}`, buildInverseIndex(GOLDEN_MACROS)), []);
});

test("a file-scoped pragma silences one expansion", () => {
  const src = String.raw`
% macro-check: allow \mathbb{N}
\p{#{\mathbb{N}} and #{\triangleq}}
`;
  assert.deepEqual(
    findHandrolls(src, buildInverseIndex(GOLDEN_MACROS)).map((h) => h.macro),
    ["defeq"],
  );
});

test("a pragma may name the macro instead of the expansion", () => {
  const src = String.raw`
% macro-check: allow \N
\p{#{\mathbb{N}}}
`;
  assert.deepEqual(findHandrolls(src, buildInverseIndex(GOLDEN_MACROS)), []);
});

test("allowedByPragma collects every allow line, whitespace-normalised", () => {
  const src = "% macro-check: allow \\mathbb{N}\n%macro-check:allow  \\triangleq\n";
  assert.deepEqual(
    [...allowedByPragma(src)].sort(),
    [String.raw`\mathbb{N}`, String.raw`\triangleq`].sort(),
  );
});

test("repeated occurrences in one span are reported individually", () => {
  // The editor squiggles each one, so per-occurrence is the contract.
  const hits = findHandrolls(
    String.raw`#{\mathbb{N} \times \mathbb{N}}`,
    buildInverseIndex(GOLDEN_MACROS),
  );
  assert.equal(hits.length, 2);
  assert.notEqual(hits[0]?.startOffset, hits[1]?.startOffset);
});

test("lineOf maps an offset back to a 1-based line", () => {
  assert.equal(lineOf(GOLDEN_TREE, 7), 1);
  assert.equal(lineOf(GOLDEN_TREE, 31), 2);
});
