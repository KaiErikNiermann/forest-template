/**
 * The inference-rule subset (scripts/build/prose/mathpar.ts): every piece is
 * found with its exact position, an edit changes only the bytes it is about,
 * and every edit leaves text that parses again with the expected shape. The
 * fixtures are shapes taken from the forest's own \infrule bodies.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  applySplices, figureSettings, figureTex, insertLine, NO_FIGURE, insertRowAfter, insertRowBefore, insertRule, labelToTex, parseMathpar, prefixOptions, removeLine,
  removeRule, removeStackCell, setFigure, setName, setPrefix, setText, stackNext, swapRules, texToLabel,
  type Item, type Lines, type Mathpar, type Rule,
} from "../prose/mathpar";

const SIDE_BY_SIDE = String.raw`
    \inferrule*[right=E-IfTrue]{
    }{
      \cif\ \ctrue\ \cthen\ t_2\ \celse\ t_3 \to t_2
    }
    \and
    \inferrule*[right=Atom-$\top$]{
      I(p) = \top
    }{
      I \models p
    }
    \and
    \inferrule*[right=E-If]{
      t_1 \to t_1'
    }{
      \cif\ t_1\ \cthen\ t_2\ \celse\ t_3 \to \cif\ t_1'\ \cthen\ t_2\ \celse\ t_3
    }
  `;
const MULTILINE = String.raw`
  \mprset{flushleft}
    \inferrule*[right=W-Elim]{
      t : W_{c:C} A(c) \vdash D(t) : \texttt{type} \\ 
      (r : C,\ s : A(r)\to W_{c:C} A(c)) \\
        \vdash \texttt{tree}_D(r,s,s_D) : D(\texttt{tree}(r,s))
    }{
      \Gamma, w : W_{c:C} A(c) \vdash \texttt{wrec}(w,b) : D(w)
    }
`;
const TREE = String.raw`
    \inferrule{
      \inferrule{
        \inferrule{
          I(p) = \top
        }{
          I \models p
        }
      }{
        I \nvDash \neg p
      }
      \quad
      \inferrule{
        I(q) = \bot
      }{
        I \nvDash q
      }
    }{
      I \nvDash (\neg p \land q)
    }`;
const UNLABELLED = String.raw`
        \inferrule{
          \{x \leq n\}\ W\ \{\overbrace{x \leq n \land x \geq n}^{x = n}\} \\ \vDash (x = n) \to x \geq n
        }{
          \{x \leq n\}\ W\ \{x \geq n\}
        }`;
const FIXTURES = [SIDE_BY_SIDE, MULTILINE, TREE, UNLABELLED];

const parse = (text: string): Mathpar => {
  const r = parseMathpar(text);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  return r.value;
};
const at = (text: string, span: { start: number; end: number }): string => text.slice(span.start, span.end);
const formulas = (lines: Lines): string[] => lines.lines.flatMap((l) => l.items.flatMap((i) => (i.kind === "math" ? [i.text] : [])));

test("the forest's shapes parse, with every piece at its exact place", () => {
  const a = parse(SIDE_BY_SIDE);
  assert.equal(a.rules.length, 3);
  assert.deepEqual(a.rules.map((r) => r.name?.text), ["E-IfTrue", String.raw`Atom-$\top$`, "E-If"]);
  assert.deepEqual(formulas(a.rules[0]!.premises), [], "an axiom has no premises");
  assert.deepEqual(formulas(a.rules[1]!.premises), [String.raw`I(p) = \top`]);
  for (const rule of a.rules) {
    assert.equal(at(SIDE_BY_SIDE, rule.name!.span), rule.name!.text);
    for (const l of [...rule.premises.lines, ...rule.conclusion.lines]) for (const i of l.items) if (i.kind === "math") assert.equal(at(SIDE_BY_SIDE, i.span), i.text);
  }
  const b = parse(MULTILINE);
  assert.equal(at(MULTILINE, b.prefix!), String.raw`\mprset{flushleft}`);
  assert.equal(b.rules[0]!.premises.lines.length, 3, "premises split at \\\\");
  const c = parse(TREE);
  const row = c.rules[0]!.premises.lines[0]!;
  assert.deepEqual(row.items.map((i) => i.kind), ["rule", "rule"], "a row of nested rules");
  const nested = (row.items[0] as { rule: Rule }).rule;
  assert.equal((nested.premises.lines[0]!.items[0] as { rule: Rule }).rule.conclusion.lines[0]!.items[0]!.kind, "math");
  assert.equal(parse(UNLABELLED).rules[0]!.name, null);
});

test("outside the subset is refused with a reason, not misread", () => {
  for (const [text, why] of [["...", /outside a rule/], [String.raw`\inferrule[left=X]{a}{b}`, /right=/], [String.raw`\inferrule{a}{b} c`, /\\and/], [String.raw`\inferrule{a % c` + "\n}{b}", /comment/]] as const) {
    const r = parseMathpar(text);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.reason, why);
  }
});

/** One random edit of `doc`: the splices, and what the result's shape must be. */
type Edit = { readonly name: string; readonly splices: readonly import("../prose/mathpar").Splice[]; readonly check: (before: Mathpar, after: Mathpar) => void; readonly touches: readonly number[] };
const editOf = (doc: Mathpar, pick: number, k: number): Edit => {
  const n = doc.rules.length;
  const r = k % n;
  const rule = doc.rules[r]!;
  switch (pick % 7) {
    case 0: {
      const ms = rule.conclusion.lines.flatMap((l) => l.items.filter((i) => i.kind === "math"));
      const m = ms[0] as { text: string; span: { start: number; end: number } } | undefined;
      if (m === undefined) return { name: "noop", splices: [], check: () => {}, touches: [] };
      return { name: "set conclusion", splices: [setText(m.span, String.raw`x \to y`)], touches: [r], check: (_, a) => assert.deepEqual(formulas(a.rules[r]!.conclusion), [String.raw`x \to y`]) };
    }
    case 1: { return { name: "rename", splices: [setName(rule, String.raw`New-$\bot$`)], touches: [r], check: (_, a) => assert.equal(a.rules[r]!.name?.text, String.raw`New-$\bot$`) };
    }
    case 2: { return { name: "unlabel", splices: [setName(rule, null)], touches: [r], check: (_, a) => assert.equal(a.rules[r]!.name, null) };
    }
    case 3: {
      const i = k % (rule.premises.lines.length + 1);
      return { name: "insert premise", splices: [insertLine(doc.text, rule.premises, i, String.raw`p \land q`)], touches: [r], check: (_, a) => assert.ok(formulas(a.rules[r]!.premises).includes(String.raw`p \land q`)) };
    }
    case 4: {
      const filled = rule.premises.lines.filter((l) => l.items.length > 0).length;
      if (filled === 0) return { name: "noop", splices: [], check: () => {}, touches: [] };
      const i = k % rule.premises.lines.length;
      return { name: "remove premise", splices: [removeLine(doc.text, rule.premises, i)], touches: [r], check: (b, a) => assert.equal(a.rules[r]!.premises.lines.filter((l) => l.items.length > 0).length, Math.max(0, b.rules[r]!.premises.lines.filter((l) => l.items.length > 0).length - (rule.premises.lines[i]!.items.length > 0 ? 1 : 0))) };
    }
    case 5: { return { name: "insert rule", splices: [insertRule(doc, r, "Fresh", String.raw`a \vdash b`)], touches: [], check: (b, a) => { assert.equal(a.rules.length, b.rules.length + 1); assert.equal(a.rules[r + 1]!.name?.text, "Fresh"); } };
    }
    default: {
      if (n < 2) return { name: "remove rule", splices: [], check: () => {}, touches: [] };
      return { name: "remove rule", splices: [removeRule(doc, r)], touches: [r], check: (b, a) => assert.equal(a.rules.length, b.rules.length - 1) };
    }
  }
};

test("an unedited parse prints back byte for byte, and a text edit to the same text changes nothing", () => {
  for (const text of FIXTURES) {
    const doc = parse(text);
    assert.equal(applySplices(text, []), text);
    for (const rule of doc.rules) for (const l of rule.conclusion.lines) for (const i of l.items) if (i.kind === "math") assert.equal(applySplices(text, [setText(i.span, i.text)]), text);
  }
});

test("random edit sequences keep the text parseable, give the expected shape, and leave other rules' bytes alone", () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: FIXTURES.length - 1 }), fc.array(fc.tuple(fc.nat(), fc.nat()), { minLength: 1, maxLength: 8 }), (which, steps) => {
    let text = FIXTURES[which]!;
    for (const [pick, k] of steps) {
      const before = parse(text);
      const edit = editOf(before, pick, k);
      const next = applySplices(text, edit.splices);
      const after = parse(next);
      edit.check(before, after);
      // Rules the edit did not touch keep their exact text (same count, same order, unless rules were added or removed).
      if (after.rules.length === before.rules.length && edit.name !== "insert rule") {
        for (const [i, rule] of before.rules.entries()) {
          if (!edit.touches.includes(i)) assert.equal(at(next, after.rules[i]!.span), at(text, rule.span), `${edit.name}: rule ${i} untouched`);
        }
      }
      text = next;
    }
  }), { numRuns: 300, seed: 20_261_127 });
});

test("swapping two rules exchanges their text and keeps the separators", () => {
  const doc = parse(SIDE_BY_SIDE);
  const next = applySplices(SIDE_BY_SIDE, swapRules(doc, 0, 2));
  const after = parse(next);
  assert.deepEqual(after.rules.map((r) => r.name?.text), ["E-If", String.raw`Atom-$\top$`, "E-IfTrue"]);
  assert.equal(next.split(String.raw`\and`).length, SIDE_BY_SIDE.split(String.raw`\and`).length);
});

test("rows: an empty item starts one, and rows insert above and below a row", () => {
  const text = String.raw`
  \inferrule*[right=T]{
    (x : A) \\\\
    \vdots \\\\
    A \\
    B
  }{
    C
  }`;
  const doc = parse(text);
  const lines = doc.rules[0]!.premises.lines;
  assert.deepEqual(lines.map((l) => l.items.length), [1, 0, 1, 0, 1, 1], "items, with empty ones as row breaks");
  // A new row below the last (B): an empty item, then the formula.
  const below = parse(applySplices(text, [insertRowAfter(text, doc.rules[0]!.premises, 5, "D")]));
  assert.deepEqual(below.rules[0]!.premises.lines.map((l) => l.items.length), [1, 0, 1, 0, 1, 1, 0, 1]);
  assert.match(applySplices(text, [insertRowAfter(text, doc.rules[0]!.premises, 5, "D")]), /B \\\\\\\\\n {4}D\n/);
  // A new row above the first: the formula, then an empty item, then the old first.
  const above = parse(applySplices(text, [insertRowBefore(text, doc.rules[0]!.premises, 0, "Z")]));
  assert.deepEqual(above.rules[0]!.premises.lines.map((l) => l.items.length), [1, 0, 1, 0, 1, 0, 1, 1]);
});

test(String.raw`the \mprset prefix is set, changed and removed as one splice`, () => {
  const plain = parse(FIXTURES[0]!);
  const left = applySplices(plain.text, [setPrefix(plain, "flushleft")]);
  assert.equal(prefixOptions(parse(left)), "flushleft");
  const back = applySplices(left, [setPrefix(parse(left), null)]);
  assert.equal(back, plain.text, "removing it gives the text back byte for byte");
  const withPrefix = parse(MULTILINE);
  assert.equal(prefixOptions(withPrefix), "flushleft");
  assert.equal(prefixOptions(parse(applySplices(MULTILINE, [setPrefix(withPrefix, "center")]))), "center");
});

test(String.raw`\rulefig is read, set, changed and removed as one splice, defaults left out`, () => {
  const plain = parse(FIXTURES[0]!);
  assert.deepEqual(figureSettings(plain), NO_FIGURE, String.raw`no \rulefig: no frame`);
  const typing = { ...NO_FIGURE, frame: true, caption: String.raw`Typing, $\Gamma$ rules`, form: String.raw`\Gamma \vdash e : \tau` };
  const framed = applySplices(plain.text, [setFigure(plain, typing)]);
  assert.match(framed, /^\s*\\rulefig\{caption=\{Typing, \$\\Gamma\$ rules\}, form=\{\\Gamma \\vdash e : \\tau\}\}\n\s*\\inferrule/);
  assert.deepEqual(figureSettings(parse(framed)), typing, "a comma inside braces stays in its value");
  // Before \mprset, which stays as it was.
  const withPrefix = parse(MULTILINE);
  const both = parse(applySplices(MULTILINE, [setFigure(withPrefix, { ...NO_FIGURE, frame: true })]));
  assert.equal(both.text.slice(both.figure!.span.start, both.figure!.span.end), String.raw`\rulefig{}`);
  assert.equal(prefixOptions(both), "flushleft");
  const moved = { ...typing, frame: false, at: "right", formAt: "left" } as const;
  const changed = applySplices(framed, [setFigure(parse(framed), moved)]);
  assert.deepEqual(figureSettings(parse(changed)), moved);
  assert.match(figureTex(moved)!, /^\\rulefig\{frame=false, caption=\{.*\}, at=right, form=\{.*\}, form-at=left\}$/);
  const back = applySplices(changed, [setFigure(parse(changed), NO_FIGURE)]);
  assert.equal(back, plain.text, "a figure that says nothing is removed, giving the text back byte for byte");
  assert.equal(parseMathpar(String.raw`\rulefig{colour=red} \inferrule{a}{b}`).ok, false, "unknown keys are outside the subset");
  assert.equal(parseMathpar(String.raw`\rulefig{at=top} \inferrule{a}{b}`).ok, false, "and unknown values");
});

test("a label's source and the TeX of a text-mode field convert both ways", () => {
  for (const [label, tex] of [["E-If", String.raw`\text{E-If}`], [String.raw`Atom-$\top$`, String.raw`\text{Atom-}\top`], [String.raw`$\Pi$-Intro`, String.raw`\Pi\text{-Intro}`]] as const) {
    assert.equal(labelToTex(label), tex);
    assert.equal(texToLabel(tex), label);
  }
  assert.equal(texToLabel(String.raw`\text{a\{b\}}`), "a{b}", "escaped braces in text");
});

test("stacks: a premise grows terms directly above or below it, and unwraps when one term is left", () => {
  const text = String.raw`
  \inferrule*[right=T]{
    A \\
    B
  }{
    C
  }`;
  const doc = parse(text);
  const a = doc.rules[0]!.premises.lines[0]!.items[0] as Extract<Item, { kind: "math" }>;
  assert.equal(a.stack, undefined, "a plain premise");
  // X above A: one item, a stack of two, B still beside it.
  const once = applySplices(text, [stackNext(a, 0, "X", "above")]);
  const stacked = parse(once).rules[0]!.premises.lines[0]!.items[0] as Extract<Item, { kind: "math" }>;
  assert.deepEqual(stacked.stack?.map((c) => c.text), ["X", "A"]);
  assert.equal(parse(once).rules[0]!.premises.lines.length, 2, "mathpar still sees two premises");
  for (const c of stacked.stack) assert.equal(once.slice(c.span.start, c.span.end), c.text);
  // ⋮ between them, then remove it, then remove X: back to the original bytes.
  const twice = applySplices(once, [stackNext(stacked, 0, String.raw`\vdots`, "below")]);
  const three = parse(twice).rules[0]!.premises.lines[0]!.items[0] as Extract<Item, { kind: "math" }>;
  assert.deepEqual(three.stack?.map((c) => c.text), ["X", String.raw`\vdots`, "A"]);
  const minusDots = applySplices(twice, [removeStackCell(three, 1)]);
  assert.equal(minusDots, once);
  const back = applySplices(once, [removeStackCell(stacked, 0)]);
  assert.equal(back, text, "a stack of one unwraps to the premise as it was");
});
