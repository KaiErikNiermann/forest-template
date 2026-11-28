/**
 * The \grammar subset (scripts/build/prose/bnf.ts): every piece is found with
 * its exact position, an edit changes only the bytes it is about, and every
 * edit leaves text that parses again with the expected shape. The fixtures
 * are the forest's own \grammar bodies (trees/003r, 003t, 0062) plus layouts
 * it does not use yet (alternatives on the relation's line, `->` and `:in:`).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  applySplices, insertAlternative, insertProduction, parseGrammar, removeAlternative, removeProduction, setAnnotation, setCategory, setCell,
  swapAlternatives, swapProductions,
  type Grammar, type Splice,
} from "../prose/bnf";

const VERBATIM = String.raw`
  \startverb
    e : Exp ::=
    | n : number
    | x : variable
    | $e_1 + e_2$ : addition
    --
    b : BExp ::=
    | $\top$ : true
    | $b_1 \land b_2$ : conjunction
    --
    s : Stmt ::=
    | skip : skip
    | $x \coloneqq e$ : assignment
  \stopverb
`;
const BARE = String.raw`
  \tau : Type ::=
  | x : variable
  | n : number
`;
const TRAILING_SPACES = "\n      F : Prop ::= \n      | $p \\in Var$ : variable \n      | $\\neg F$ : negation \n      | $F \\land F$ : conjunction \n    ";
const INLINE = String.raw`
  \startverb
    e ::= n : number | x | y : name
    -- t -> A | B
    -- x :in: S
  \stopverb
`;
const FIXTURES = [VERBATIM, BARE, TRAILING_SPACES, INLINE];

const parse = (text: string): Grammar => {
  const r = parseGrammar(text);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  return r.value;
};
const at = (text: string, span: { start: number; end: number }): string => text.slice(span.start, span.end);
const apply = (g: Grammar, ...splices: Splice[]): string => applySplices(g.text, splices);

/** What a grammar says, without positions: the model the random edits are checked against. */
interface Row { meta: string; category: string | null; relation: string; alts: { expr: string; annotation: string | null }[] }
const shape = (g: Grammar): Row[] => g.productions.map((p) => ({
  meta: p.meta.text,
  category: p.category?.text ?? null,
  relation: p.relation.text,
  alts: p.alternatives.map((a) => ({ expr: a.expr.text, annotation: a.annotation?.text ?? null })),
}));

test("the forest's shapes parse, with every piece at its exact place", () => {
  const g = parse(VERBATIM);
  assert.deepEqual(shape(g).map((r) => [r.meta, r.category, r.relation, r.alts.length]), [["e", "Exp", "::=", 3], ["b", "BExp", "::=", 2], ["s", "Stmt", "::=", 2]]);
  const [e] = g.productions;
  assert.equal(at(VERBATIM, e!.span), "e : Exp ::=\n    | n : number\n    | x : variable\n    | $e_1 + e_2$ : addition");
  assert.equal(at(VERBATIM, e!.meta.span), "e");
  assert.equal(at(VERBATIM, e!.category!.span), "Exp");
  assert.equal(at(VERBATIM, e!.relation.span), "::=");
  assert.deepEqual(e!.alternatives.map((a) => at(VERBATIM, a.span)), ["| n : number", "| x : variable", "| $e_1 + e_2$ : addition"]);
  assert.deepEqual(e!.alternatives.map((a) => [a.expr.text, a.annotation!.text]), [["n", "number"], ["x", "variable"], ["$e_1 + e_2$", "addition"]]);
  assert.equal(at(VERBATIM, g.inner).trim().startsWith("e : Exp"), true, String.raw`inner is what the \startverb wraps`);
  assert.deepEqual(g.productions.map((p) => [p.delimBefore !== null, p.delimAfter !== null]), [[false, true], [true, true], [true, false]]);
  for (const text of FIXTURES) {
    const doc = parse(text);
    for (const p of doc.productions) {
      for (const c of [p.meta, p.category, p.relation, ...p.alternatives.flatMap((a) => [a.expr, a.annotation])]) if (c !== null) assert.equal(at(text, c.span), c.text);
    }
  }
});

test("layouts the forest does not use yet: alternatives on the relation's line, no annotation, other relations", () => {
  const g = parse(INLINE);
  assert.deepEqual(shape(g), [
    { meta: "e", category: null, relation: "::=", alts: [{ expr: "n", annotation: "number" }, { expr: "x", annotation: null }, { expr: "y", annotation: "name" }] },
    { meta: "t", category: null, relation: "->", alts: [{ expr: "A", annotation: null }, { expr: "B", annotation: null }] },
    { meta: "x", category: null, relation: ":in:", alts: [{ expr: "S", annotation: null }] },
  ]);
  const first = g.productions[0]!.alternatives;
  assert.deepEqual(first.map((a) => at(INLINE, a.span)), ["n : number", "| x", "| y : name"], "a first alternative has no | of its own");
});

test("simplebnf's own rules: it splits on its separators in math too, and skips blank rows", () => {
  const g = parse("a ::= $|x|$ | y : z --\n -- \n b ::= {} : note");
  assert.deepEqual(shape(g).map((r) => r.alts.map((a) => a.expr)), [["$", "x", "$", "y"], [""]], "| inside $…$ separates; blank alternatives and productions are skipped");
  assert.equal(parse("::=\n | a").productions[0]!.meta.text, "", "an empty metavariable");
  assert.deepEqual(shape(parse("{} ::= {} : {}")), [{ meta: "", category: null, relation: "::=", alts: [{ expr: "", annotation: "" }] }], "a lone {} reads as empty");
  assert.equal(parse(" \n ").productions.length, 0, "no productions is a grammar too");
});

test("outside the subset is refused with a reason, not misread", () => {
  const cases: [string, RegExp][] = [
    ["a b c", /No relation/],
    ["a ::= b -> c", /Malformed production/],
    ["a : b : c ::= d", /Malformed LHS/],
    ["a ::= b : c : d", /Malformed alternative/],
    ["a ::= b // c", /single-line-delim/],
    ["a ::= b % c\n | d", /comment/],
    [String.raw`\startverb a ::= b`, /without \\stopverb/],
    [String.raw`x \startverb a ::= b \stopverb`, /without \\startverb/],
    [String.raw`\startverb a ::= b \stopverb c`, /after \\stopverb/],
    [String.raw`a ::= b \stopverb`, /without \\startverb/],
  ];
  for (const [text, why] of cases) {
    const r = parseGrammar(text);
    assert.equal(r.ok, false, text);
    if (!r.ok) assert.match(r.reason, why, text);
  }
  assert.equal(parseGrammar(String.raw`a ::= 100\% | b`).ok, true, String.raw`an escaped \% is no comment`);
});

test("an unedited parse prints back byte for byte, and a cell set to its own text changes nothing", () => {
  for (const text of FIXTURES) {
    const g = parse(text);
    assert.equal(applySplices(text, []), text);
    for (const p of g.productions) {
      assert.equal(apply(g, setCell(p.meta, p.meta.text)), text);
      for (const a of p.alternatives) assert.equal(apply(g, setCell(a.expr, a.expr.text)), text);
    }
  }
});

test("a cell is replaced alone; empty text is written {} so the row keeps its place", () => {
  const g = parse(VERBATIM);
  const alt = g.productions[0]!.alternatives[1]!;
  const next = apply(g, setCell(alt.expr, "z"));
  assert.equal(next, VERBATIM.replace("| x : variable", "| z : variable"));
  const emptied = apply(g, setCell(alt.expr, ""));
  assert.equal(emptied, VERBATIM.replace("| x : variable", "| {} : variable"));
  assert.equal(parse(emptied).productions[0]!.alternatives[1]!.expr.text, "");
  assert.equal(parse(emptied).productions[0]!.alternatives.length, 3);
});

test("category and annotation: added, changed and removed with their colon", () => {
  const g = parse(VERBATIM);
  const [e] = g.productions;
  assert.equal(apply(g, setCategory(e!, null)), VERBATIM.replace("e : Exp ::=", "e ::="));
  assert.equal(apply(g, setCategory(e!, "Expr")), VERBATIM.replace("e : Exp ::=", "e : Expr ::="));
  const bare = parse(INLINE);
  const withCat = apply(bare, setCategory(bare.productions[0]!, "Exp"));
  assert.equal(withCat, INLINE.replace("e ::=", "e : Exp ::="));
  assert.equal(apply(parse(withCat), setCategory(parse(withCat).productions[0]!, null)), INLINE, "removing what was added gives the text back");
  const alt = bare.productions[0]!.alternatives[1]!;
  const noted = apply(bare, setAnnotation(alt, "var"));
  assert.equal(noted, INLINE.replace("| x |", "| x : var |"));
  assert.equal(apply(parse(noted), setAnnotation(parse(noted).productions[0]!.alternatives[1]!, null)), INLINE);
  assert.equal(apply(g, setAnnotation(e!.alternatives[0]!, null)), VERBATIM.replace("| n : number", "| n"));
  assert.equal(parse(apply(g, setAnnotation(e!.alternatives[0]!, ""))).productions[0]!.alternatives[0]!.annotation?.text, "", "an empty annotation is {}");
});

test("alternatives: inserted as a line like their siblings, removed with their line", () => {
  const g = parse(VERBATIM);
  for (const [p, alts] of g.productions.entries()) {
    for (let i = 0; i <= alts.alternatives.length; i += 1) {
      const next = apply(g, insertAlternative(g, p, i, "new", "note"));
      const after = parse(next);
      assert.deepEqual(after.productions[p]!.alternatives[i]!.expr.text, "new");
      assert.equal(after.productions[p]!.alternatives[i]!.annotation!.text, "note");
      assert.match(next, /\n {4}\| new : note\n/, "indented like its siblings");
      assert.equal(apply(after, removeAlternative(after, p, i)), VERBATIM, "removing it gives the text back byte for byte");
    }
  }
  const front = apply(g, insertAlternative(g, 0, 0, "n0"));
  assert.match(front, /::=\n {4}\| n0\n {4}\| n : number/);
  const empty = parse(apply(g, insertAlternative(g, 0, 1, "")));
  assert.equal(empty.productions[0]!.alternatives.length, 4, "an empty expression keeps its row");
  assert.equal(empty.productions[0]!.alternatives[1]!.expr.text, "");
});

test("alternatives on one line: a first one without | takes the place, the rest go inline", () => {
  const g = parse(INLINE);
  const front = parse(apply(g, insertAlternative(g, 0, 0, "w")));
  assert.deepEqual(front.productions[0]!.alternatives.map((a) => a.expr.text), ["w", "n", "x", "y"]);
  const middle = parse(apply(g, insertAlternative(g, 0, 2, "w")));
  assert.deepEqual(middle.productions[0]!.alternatives.map((a) => a.expr.text), ["n", "x", "w", "y"]);
  assert.equal(apply(middle, removeAlternative(middle, 0, 2)), INLINE, "an inline alternative leaves its neighbours' text");
  const gone = apply(g, removeAlternative(g, 0, 1));
  assert.equal(gone, INLINE.replace("| x ", ""));
  const last = apply(g, removeAlternative(g, 1, 1));
  assert.equal(parse(last).productions[1]!.alternatives.length, 1);
  const no = parse(BARE);
  assert.match(apply(no, insertAlternative(no, 0, 2, "m")), /\n {2}\| n : number\n {2}\| m$/m, String.raw`a body without \startverb keeps its indentation`);
});

test("an alternative on a production with none sits one step in from its LHS", () => {
  const g = parse("\n  a ::=\n");
  assert.equal(apply(g, insertAlternative(g, 0, 0, "x")), "\n  a ::=\n    | x\n");
});

test("swapping two alternatives exchanges their content and keeps the |s, also for a first one without |", () => {
  const g = parse(VERBATIM);
  const swapped = apply(g, ...swapAlternatives(g, 0, 0, 2));
  assert.deepEqual(shape(parse(swapped))[0]!.alts.map((a) => a.expr), ["$e_1 + e_2$", "x", "n"]);
  assert.equal(apply(parse(swapped), ...swapAlternatives(parse(swapped), 0, 0, 2)), VERBATIM, "twice is the identity");
  const inline = parse(INLINE);
  const out = apply(inline, ...swapAlternatives(inline, 0, 0, 2));
  assert.deepEqual(shape(parse(out))[0]!.alts, [{ expr: "y", annotation: "name" }, { expr: "x", annotation: null }, { expr: "n", annotation: "number" }]);
  assert.equal(out, INLINE.replace("n : number | x | y : name", "y : name | x | n : number"));
});

test("productions: inserted with their --, removed with one --, swapped keeping the --s", () => {
  const g = parse(VERBATIM);
  for (let i = 0; i <= g.productions.length; i += 1) {
    const next = apply(g, insertProduction(g, i, "t", "Ty", "int"));
    const after = parse(next);
    assert.deepEqual(shape(after)[i], { meta: "t", category: "Ty", relation: "::=", alts: [{ expr: "int", annotation: null }] });
    assert.equal(after.productions.length, 4);
    assert.match(next, /\n {4}t : Ty ::=\n {4}\| int\n/, "laid out like its neighbours");
    assert.equal(apply(after, removeProduction(after, i)), VERBATIM, `removing production ${i} gives the text back byte for byte`);
  }
  const gone = parse(apply(g, removeProduction(g, 1)));
  assert.deepEqual(shape(gone).map((r) => r.meta), ["e", "s"]);
  const both = parse(apply(g, ...swapProductions(g, 0, 2)));
  assert.deepEqual(shape(both).map((r) => r.meta), ["s", "b", "e"]);
  assert.equal(at(apply(g, ...swapProductions(g, 0, 2)), both.productions[1]!.span), at(VERBATIM, g.productions[1]!.span));
  assert.equal(parse(apply(g, insertProduction(g, 0, "", null, ""))).productions[0]!.meta.text, "", "an empty metavariable and expression stay in the parse");
});

test("the last production goes with the -- before it, the only one with nothing, and an empty grammar takes one", () => {
  const g = parse(INLINE);
  assert.equal(apply(g, removeProduction(g, 2)), INLINE.replace("\n    -- x :in: S", ""));
  const single = parse(String.raw`\startverb a ::= x \stopverb`);
  const none = parse(apply(single, removeProduction(single, 0)));
  assert.equal(none.productions.length, 0);
  assert.deepEqual(shape(parse(apply(none, insertProduction(none, 0, "b", null, "y")))), [{ meta: "b", category: null, relation: "::=", alts: [{ expr: "y", annotation: null }] }]);
});

// ---- random edit sequences, checked against a model of the grammar

interface Edit { readonly splices: readonly Splice[]; readonly next: Row[]; /** [old index, new index] of the productions whose bytes must not change. */ readonly kept: readonly (readonly [number, number])[] }
const WORDS = ["n", "$e_1 + e_2$", "if $b$ then $s$", "", "z"];
const NOTES = ["number", "", "addition"];

/** `xs` with `del` items from `at` replaced by `ins` (Array#toSpliced, which the ES2022 target lacks). */
const splice = <T,>(xs: readonly T[], at: number, del: number, ...ins: T[]): T[] => [...xs.slice(0, at), ...ins, ...xs.slice(at + del)];

const keep = (n: number, skip: readonly number[], shift: (i: number) => number = (i) => i): [number, number][] =>
  Array.from({ length: n }, (_, i) => i).filter((i) => !skip.includes(i)).map((i) => [i, shift(i)]);

/** One random edit of `g`, as splices plus the grammar it must give. */
const editOf = (g: Grammar, pick: number, k: number, j: number): Edit => {
  const rows = shape(g);
  const n = rows.length;
  const word = WORDS[k % WORDS.length]!;
  const note = NOTES[j % NOTES.length]!;
  const p = n === 0 ? 0 : k % n;
  const alts = g.productions[p]?.alternatives ?? [];
  const m = alts.length;
  const row = rows[p]!;
  const same = (splices: Splice[], change: (r: Row) => Row, skip: readonly number[] = [p]): Edit => ({ splices, next: rows.map((r, i) => (i === p ? change(r) : r)), kept: keep(n, skip) });
  const noop: Edit = { splices: [], next: rows, kept: keep(n, []) };
  if (n === 0) return { splices: [insertProduction(g, 0, "A", null, word)], next: [{ meta: "A", category: null, relation: "::=", alts: [{ expr: word, annotation: null }] }], kept: [] };
  const a = j % Math.max(m, 1);
  const edited = (change: (alts: Row["alts"]) => Row["alts"]) => (r: Row): Row => ({ ...r, alts: change(r.alts) });
  switch (pick % 10) {
    case 0: { return m === 0 ? noop : same([setCell(alts[a]!.expr, word)], edited((xs) => xs.map((x, i) => (i === a ? { ...x, expr: word } : x)))); }
    case 1: { return m === 0 ? noop : same([setAnnotation(alts[a]!, j % 4 === 3 ? null : note)], edited((xs) => xs.map((x, i) => (i === a ? { ...x, annotation: j % 4 === 3 ? null : note } : x)))); }
    case 2: { return same([setCategory(g.productions[p]!, j % 3 === 2 ? null : note)], (r) => ({ ...r, category: j % 3 === 2 ? null : note })); }
    case 3: { return same([insertAlternative(g, p, a, word, j % 2 === 0 ? note : undefined)], edited((xs) => splice(xs, a, 0, { expr: word, annotation: j % 2 === 0 ? note : null }))); }
    case 4: { return m === 0 ? noop : same([removeAlternative(g, p, a)], edited((xs) => splice(xs, a, 1))); }
    case 5: {
      const b = (a + 1) % Math.max(m, 1);
      if (m < 2) return noop;
      return same([...swapAlternatives(g, p, a, b)], edited((xs) => xs.map((x, i) => (i === a ? xs[b]! : (i === b ? xs[a]! : x)))));
    }
    case 6: { return { splices: [insertProduction(g, p, word, note, word)], next: splice(rows, p, 0, { meta: word, category: note, relation: row.relation, alts: [{ expr: word, annotation: null }] }), kept: keep(n, [], (i) => (i < p ? i : i + 1)) }; }
    case 7: { return { splices: [removeProduction(g, p)], next: splice(rows, p, 1), kept: keep(n, [p], (i) => (i < p ? i : i - 1)) }; }
    case 8: {
      const q = (p + 1) % n;
      return { splices: [...swapProductions(g, p, q)], next: rows.map((r, i) => (i === p ? rows[q]! : (i === q ? rows[p]! : r))), kept: keep(n, [p, q]) };
    }
    default: { return { splices: [insertProduction(g, n, "L", null, word)], next: [...rows, { meta: "L", category: null, relation: rows.at(-1)!.relation, alts: [{ expr: word, annotation: null }] }], kept: keep(n, []) }; }
  }
};

test("random edit sequences keep the text parseable, give the expected shape, and leave other productions' bytes alone", () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: FIXTURES.length - 1 }), fc.array(fc.tuple(fc.nat(), fc.nat(), fc.nat()), { minLength: 1, maxLength: 10 }), (which, steps) => {
    let text = FIXTURES[which]!;
    for (const [pick, k, j] of steps) {
      const before = parse(text);
      const edit = editOf(before, pick, k, j);
      const next = applySplices(text, edit.splices);
      const after = parse(next);
      assert.deepEqual(shape(after), edit.next, `edit ${pick % 10}: ${JSON.stringify(next)}`);
      for (const [from, to] of edit.kept) assert.equal(at(next, after.productions[to]!.span), at(text, before.productions[from]!.span), `production ${from} untouched`);
      text = next;
    }
  }), { numRuns: 400, seed: 20_261_127 });
});
