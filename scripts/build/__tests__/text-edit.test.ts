/**
 * The paragraph text editor's source rewriting (scripts/build/prose/text-edit.ts):
 * atoms survive byte for byte, an unchanged gap keeps its bytes (line breaks
 * and indentation included), and the write is the smallest splice.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { bodyOf, collapse, editedBody, gapsAgree, segment, smallestSplice, textProblem, type Segments } from "../prose/text-edit";

const RUNS = Number(process.env["FUZZ_RUNS"] ?? 300);
const SEED = 20_261_126;
const enc = new TextEncoder();

/** Cut `\p{…}` source written as alternating gaps and atoms. */
const cut = (gaps: readonly string[], atoms: readonly string[]): { source: Uint8Array; segments: Segments } => {
  let text = String.raw`\p{`;
  const ranges: { start: number; end: number }[] = [];
  for (const [i, gap] of gaps.entries()) {
    text += gap;
    const atom = atoms[i];
    if (atom === undefined) continue;
    const start = enc.encode(text).length;
    text += atom;
    ranges.push({ start, end: enc.encode(text).length });
  }
  text += "}";
  const source = enc.encode(text);
  const segments = segment(source, bodyOf(source)!, ranges);
  assert.ok(segments !== null);
  return { source, segments };
};

const apply = (before: string, splice: { start: number; end: number; text: string } | null): string => {
  if (splice === null) return before;
  const bytes = enc.encode(before);
  return new TextDecoder().decode(bytes.subarray(0, splice.start)) + splice.text + new TextDecoder().decode(bytes.subarray(splice.end));
};

test("a body is cut into gaps and atoms, and gaps agree with what the page shows", () => {
  const { segments } = cut(["A ", " and\n    more ", "."], [String.raw`\em{x}`, "#{a+b}"]);
  assert.deepEqual(segments.atoms, [String.raw`\em{x}`, "#{a+b}"]);
  assert.deepEqual(segments.gaps, ["A ", " and\n    more ", "."]);
  assert.ok(gapsAgree(segments.gaps, ["A ", " and more ", "."]));
  assert.ok(!gapsAgree(segments.gaps, ["A ", " and less ", "."]));
});

test("whitespace against the braces does not count against agreeing", () => {
  const { segments } = cut(["\n    ", ": A formula.\n  "], [String.raw`\strong{Satisfiable}`]);
  // The page shows no text before the bold word and none after the full stop.
  assert.ok(gapsAgree(segments.gaps, ["", ": A formula."]));
  // Between atoms whitespace still counts: a missing space there is a different text.
  const { segments: inner } = cut(["a ", " b"], ["#{x}"]);
  assert.ok(!gapsAgree(inner.gaps, ["a", " b"]));
});

test("an edit in one gap changes only that gap, and keeps its surrounding whitespace", () => {
  const { segments } = cut(["First line\n    second ", " end."], ["#{x}"]);
  const before = segments.gaps.map(collapse);
  const result = editedBody(segments, before, ["First line second ", " ending."], [true]);
  assert.ok(result.ok);
  assert.equal(result.body, "First line\n    second #{x} ending.");
});

test("an edit at either end keeps the line breaks against the braces", () => {
  const { segments } = cut(["\n  Start ", " end.\n"], ["#{x}"]);
  const result = editedBody(segments, ["Start ", " end."], ["New start ", " end, more"], [true]);
  assert.ok(result.ok);
  assert.equal(result.body, "\n  New start #{x} end, more\n");
});

test("deleting an atom takes its source with it and joins its gaps", () => {
  const { segments } = cut(["a ", " b"], [String.raw`\em{x}`]);
  const result = editedBody(segments, ["a ", " b"], ["a  b"], [false]);
  assert.ok(result.ok);
  // The joined gap reads as it did ("a b"), so its bytes stay as written.
  assert.equal(result.body, "a  b");
  const typed = editedBody(segments, ["a ", " b"], ["a c b"], [false]);
  assert.ok(typed.ok);
  assert.equal(typed.body, "a c b");
});

test("text that would start markup is refused", () => {
  for (const ch of ["\\", "{", "}", "%", "#", "[", "]"]) assert.notEqual(textProblem(`a ${ch} b`), null, ch);
  assert.equal(textProblem("plain (with parens), dashes — and é"), null);
  const { segments } = cut(["a"], []);
  assert.equal(editedBody(segments, ["a"], ["a {b}"], []).ok, false);
});

test("the smallest splice leaves the common prefix and suffix alone, on character boundaries", () => {
  assert.equal(smallestSplice("same", "same"), null);
  const s = smallestSplice("a café b", "a cafè b");
  assert.ok(s !== null);
  assert.equal(apply("a café b", s), "a cafè b");
  assert.deepEqual([s.start, s.end], [5, 7], "only the two bytes of é");
});

const word = fc.stringMatching(/^[a-zé]{1,6}$/);
const space = fc.constantFrom(" ", "\n  ", "\n\n    ", "  ");
const gapArb = fc.array(fc.tuple(word, space), { minLength: 0, maxLength: 4 }).map((parts) => parts.map(([w, s]) => w + s).join(""));
const atomArb = fc.constantFrom(String.raw`\em{x}`, "#{a+b}", String.raw`\cite{k}`, "[t](0001)");

test("unchanged gaps keep their bytes, atoms survive in order, and the splice rebuilds the body exactly", () => {
  const arb = fc.array(atomArb, { minLength: 0, maxLength: 4 }).chain((atoms) =>
    fc.tuple(fc.constant(atoms), fc.array(gapArb, { minLength: atoms.length + 1, maxLength: atoms.length + 1 }),
      fc.nat(), fc.option(word, { nil: undefined })));
  fc.assert(fc.property(arb, ([atoms, gaps, which, replacement]) => {
    const { segments } = cut(gaps, atoms);
    const before = segments.gaps.map(collapse);
    const target = which % before.length;
    // The edit: replace the gap's text by a word (or leave everything as it was).
    const after = before.map((g, i) => (i === target && replacement !== undefined ? ` ${replacement} ` : g));
    const result = editedBody(segments, before, after, atoms.map(() => true));
    assert.ok(result.ok);
    const oldBody = segments.gaps.map((g, i) => g + (segments.atoms[i] ?? "")).join("");
    if (replacement === undefined || collapse(after[target]!) === collapse(before[target]!)) {
      assert.equal(result.body, oldBody, "no change, no new bytes");
    }
    // An edit that changes nothing visible in the source (a space against a brace) writes nothing.
    if (result.body === oldBody) {
      assert.equal(smallestSplice(oldBody, result.body), null);
      return;
    }
    // Every atom, in order, byte for byte.
    let from = 0;
    for (const atom of atoms) {
      const at = result.body.indexOf(atom, from);
      assert.ok(at !== -1, `${atom} kept`);
      from = at + atom.length;
    }
    // The splice touches only the edited gap's bytes.
    const splice = smallestSplice(oldBody, result.body)!;
    const gapStart = enc.encode(segments.gaps.slice(0, target).map((g, i) => g + segments.atoms[i]).join("")).length;
    const gapEnd = gapStart + enc.encode(segments.gaps[target]).length;
    assert.ok(splice.start >= gapStart && splice.end <= gapEnd, "the write stays inside the edited gap");
    assert.equal(apply(oldBody, splice), result.body);
  }), { seed: SEED, numRuns: RUNS });
});
