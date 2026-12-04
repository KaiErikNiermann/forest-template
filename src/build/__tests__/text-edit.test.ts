/**
 * The paragraph text editor's source rewriting (src/build/prose/text-edit.ts):
 * atoms survive byte for byte, an unchanged gap keeps its bytes (line breaks
 * and indentation included), and the write is the smallest splice.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { foresterSyntax, hasForester } from "./forester-syntax";
import { bodyOf, collapse, editedBody, gapsAgree, segment, replant, smallestSplice, spliceText, textProblem, writeSplice, type Segments } from "../prose/text-edit";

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

test("text that would start markup is refused, and balanced brackets, # and % are written", () => {
  for (const bad of [String.raw`a \b`, "#{x}", "##{x}", "#x", "a {b", "a ]b", "(a]", "a )"]) assert.notEqual(textProblem(bad), null, bad);
  for (const ok of ["plain (with parens), dashes — and é", "a {b} [c] (d) # e", "100%"]) assert.equal(textProblem(ok), null, ok);
  assert.equal(textProblem(["a (b", "c) d"]), null, "a bracket may close in a later text run");
  const { segments } = cut(["a"], []);
  assert.equal(editedBody(segments, ["a"], ["a {b"], []).ok, false);
  const pct = editedBody(segments, ["a"], ["a 100% {b}"], []);
  assert.ok(pct.ok && pct.body === String.raw`a 100\% {b}`, "% is written escaped, balanced braces as typed");
});

test(String.raw`a gap holding \% agrees with the % the page shows`, () => {
  const { segments } = cut([String.raw`50\% off`], []);
  assert.ok(gapsAgree(segments.gaps, ["50% off"]));
  const kept = editedBody(segments, ["50% off"], ["50% off"], []);
  assert.ok(kept.ok && kept.body === String.raw`50\% off`, "an unchanged gap keeps its bytes");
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

test("what typed text is written as parses in forester", { skip: !hasForester }, () => {
  const { segments } = cut(["a"], []);
  const typed = ["50% off {braces} [squares] (parens) and a # sign", "nested ({[x]})"];
  const bodies = typed.map((text) => {
    const edit = editedBody(segments, ["a"], [text], []);
    assert.ok(edit.ok, text);
    return edit.ok ? edit.body : "";
  });
  // forester query syntax exits non-zero on a parse error, so one call checks them all.
  assert.equal(foresterSyntax(bodies.map((b) => String.raw`\p{${b}}`), "text-edit").length, bodies.length);
});

test("white space before a block atom (a nested list) is kept when the text before it is edited, as against a brace", () => {
  const source = "\\li{beta\n    \\ul{\\li{gamma}}\n  }";
  const bytes = new TextEncoder().encode(source);
  const body = bodyOf(bytes)!;
  const at = source.indexOf(String.raw`\ul`);
  const segments = segment(bytes, body, [{ start: at, end: source.indexOf("}}") + 2 }])!;
  const result = editedBody(segments, ["beta ", " "], ["beta twox", " "], [true], [true]);
  assert.ok(result.ok);
  assert.equal(result.body, "beta twox\n    \\ul{\\li{gamma}}\n  ");
});


test("a write's splice carries a few bytes of context each side, so an insertion expects text and cannot land at a shifted offset", () => {
  const s = writeSplice("alpha beta gamma", "alpha betaX gamma")!;
  assert.ok(s.expected.length > 0, "an insertion still expects bytes");
  assert.equal(s.expected.replace("beta", "betaX"), s.text);
  assert.ok(s.expected.length <= 16 + 1);
  // Never cuts a character in two.
  const u = writeSplice("€€€€€€ x €€€€€€", "€€€€€€ y €€€€€€")!;
  assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(new TextEncoder().encode(u.expected)));
  assert.ok(!u.expected.includes("�"));
  assert.equal(writeSplice("same", "same"), null);
});

/** Apply a byte splice to `file`, checking it reads what it expects first. */
const applyBytes = (file: string, s: { start: number; end: number; text: string; expected: string }): string => {
  assert.equal(new TextDecoder().decode(enc.encode(file).subarray(s.start, s.end)), s.expected, "the target reads what the write expects");
  return spliceText(file, s);
};

test("replant places an edit where its element now stands, past non-ASCII text that moved it", () => {
  const before = String.raw`\p{The second line}`;
  const after = String.raw`\p{The 2nd line}`;
  const file = `\\title{é ü}\n\\author{someone}\n\\p{First}\n${before}\n\\p{Last}\n`;
  const s = replant(file, before, after)!;
  assert.equal(applyBytes(file, s), file.replace(before, after));
});

test("replant refuses an element that is gone, doubled, or unchanged", () => {
  const before = String.raw`\p{x}`;
  assert.equal(replant(String.raw`\p{y}`, before, String.raw`\p{z}`), null);
  assert.equal(replant(`${before}\n${before}`, before, String.raw`\p{z}`), null);
  assert.equal(replant(before, before, before), null);
  assert.equal(replant("anything", "", "x"), null);
});

test("replant: for any file holding the element once, the write turns it into the edit there and touches nothing else", () => {
  const piece = fc.string({ unit: fc.constantFrom("a", "b", "é", "€", "\n", "{", "}", " "), maxLength: 30 });
  fc.assert(fc.property(piece, piece, piece, piece, (head, tail, body, edited) => {
    const before = String.raw`\p{${body}}`;
    const after = String.raw`\p{${edited}}`;
    const file = `${head}\u0001${before}\u0001${tail}`;
    fc.pre(!`${head}\u0001`.includes(before) && file.indexOf(before) === file.lastIndexOf(before));
    const s = replant(file, before, after);
    if (body === edited) { assert.equal(s, null); return; }
    assert.equal(applyBytes(file, s!), `${head}\u0001${after}\u0001${tail}`);
  }), { numRuns: RUNS, seed: SEED });
});
