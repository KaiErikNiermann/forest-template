import assert from "node:assert/strict";
import { test } from "node:test";
import { controlWords, extractFromCells, rankControlWords, seedSnippets } from "../snippets";

const cells = [
  { tex: String.raw`\Gamma \vdash e : A`, count: 9 },
  { tex: String.raw`\Gamma, x : A \vdash e : B`, count: 4 },
  { tex: String.raw`A \to B`, count: 6 },
  { tex: String.raw`\mathcal{C}`, count: 1 },
  { tex: String.raw`\Gamma \vdash \text{a very long cell that goes past the limit set below}`, count: 50 },
];

test("controlWords reads words, not symbols", () => {
  assert.deepEqual(controlWords(String.raw`a \, \to b \\ \mathcal{C}`), [String.raw`\to`, String.raw`\mathcal`]);
});

test("rankControlWords counts cells weighted by use, once per cell", () => {
  const ranked = rankControlWords([{ tex: String.raw`\to \to`, count: 3 }, { tex: String.raw`\vdash`, count: 5 }]);
  assert.deepEqual(ranked, [{ word: String.raw`\vdash`, cells: 5 }, { word: String.raw`\to`, cells: 3 }]);
});

test("extractFromCells offers the shortest short cell for each frequent word, skipping repeats", () => {
  const out = extractFromCells(cells, { symbols: 2, cells: 0, maxLength: 40 });
  assert.deepEqual(out.map((s) => [s.id, s.tex]), [[String.raw`symbol:\Gamma`, String.raw`\Gamma \vdash e : A`]]);
});

test("extractFromCells adds the most frequent whole cells once", () => {
  const out = extractFromCells(cells, { symbols: 0, cells: 2, maxLength: 40 });
  assert.deepEqual(out.map((s) => s.tex), [String.raw`\Gamma \vdash e : A`, String.raw`A \to B`]);
  assert.ok(out.every((s) => s.source === "cell"));
});

test("a cell chosen for a word is not offered again as a frequent cell", () => {
  const out = extractFromCells(cells, { symbols: 3, cells: 3, maxLength: 40 });
  assert.equal(new Set(out.map((s) => s.tex)).size, out.length);
});

test("the seed list covers the observed differences", () => {
  const tex = seedSnippets().map((s) => s.tex).join(" ");
  for (const word of [String.raw`\to`, String.raw`\texttt`, String.raw`\vdots`, String.raw`\mathcal`, String.raw`\equiv`, String.raw`\vdash`, String.raw`\models`, String.raw`\nvDash`, String.raw`\langle`, String.raw`\rangle`, String.raw`\text`, String.raw`\square`]) {
    assert.ok(tex.includes(word), word);
  }
});
