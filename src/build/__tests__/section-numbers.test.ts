/**
 * The section-numbering rule (src/build/render/section-numbers.ts), which
 * the build and the dev page both run.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { NBSP, numberSections, shouldNumberSection, taxonLabel, type SectionFacts, type SectionSpec } from "../render/section-numbers";

const sec = (ref: string, main: readonly SectionSpec<string>[] = [], extra: Partial<SectionSpec<string>> = {}): SectionSpec<string> =>
  ({ ref, unnumbered: false, number: "", main, back: [], ...extra });

/** What a heading shows: its label for the section, as the page and the build write it. */
const shownAs = (facts: ReadonlyMap<string, SectionFacts>, ref: string, taxon = "Quiz"): string => {
  const f = facts.get(ref)!;
  return taxonLabel(taxon, shouldNumberSection(f, false), f.structural, "", `.${NBSP}`);
};

test("a container counts its sections from 1 and prefixes its own number", () => {
  const facts = numberSections(sec("root", [sec("a", [sec("a1"), sec("a2")]), sec("b", [sec("b1"), sec("b2")])]));
  assert.deepEqual(["a", "a1", "a2", "b", "b1", "b2"].map((r) => facts.get(r)!.structural), ["1", "1.1", "1.2", "2", "2.1", "2.2"]);
  assert.equal(facts.get("root")!.structural, "");
});

test("an unnumbered section is skipped by its container's count and hides its descendants' numbers", () => {
  const facts = numberSections(sec("root", [sec("a"), sec("u", [sec("u1"), sec("u2")], { unnumbered: true }), sec("b")]));
  assert.equal(facts.get("u")!.structural, "");
  assert.equal(facts.get("b")!.structural, "2");
  // The children of u still count from 1 under u's own (empty) prefix, but are never shown.
  assert.equal(facts.get("u1")!.structural, "1");
  assert.equal(shouldNumberSection(facts.get("u1")!, false), false);
  assert.equal(shouldNumberSection(facts.get("b")!, false), true);
});

test("the root, a backmatter section and an only child with one child are not shown", () => {
  const facts = numberSections(sec("root", [sec("only", [sec("deep", [sec("deeper"), sec("deeper2")])])], { back: [sec("note")] }));
  assert.equal(shouldNumberSection(facts.get("root")!, false), false);
  assert.equal(shouldNumberSection(facts.get("only")!, false), false);
  assert.equal(shouldNumberSection(facts.get("deep")!, false), true);
  assert.equal(shouldNumberSection(facts.get("deeper")!, false), true);
  assert.equal(shouldNumberSection(facts.get("note")!, false), false);
  assert.equal(facts.get("note")!.inBackmatter, true);
});

test("an only child that has several children of its own is shown, and an explicit number always is", () => {
  const facts = numberSections(sec("root", [sec("only", [sec("x"), sec("y")])]));
  assert.equal(shouldNumberSection(facts.get("only")!, false), true);
  assert.equal(shouldNumberSection(numberSections(sec("root", [sec("lone")])).get("lone")!, true), true);
});

test("a move out of a container of two leaves the other section unshown", () => {
  const before = numberSections(sec("root", [sec("a", [sec("a1"), sec("a2")]), sec("b")]));
  assert.equal(shownAs(before, "a1"), `Quiz${NBSP}1.1.${NBSP}`);
  const after = numberSections(sec("root", [sec("a", [sec("a1")]), sec("b", [sec("a2")]), sec("c")]));
  // a1 is now an only child without children; a2 is one too.
  assert.equal(shownAs(after, "a1"), `Quiz.${NBSP}`);
  assert.equal(shownAs(after, "a2"), `Quiz.${NBSP}`);
});

test("the label joins taxon, number and suffix as the XSLT does", () => {
  assert.equal(taxonLabel("Quiz", true, "2.2", "", `.${NBSP}`), `Quiz${NBSP}2.2.${NBSP}`);
  assert.equal(taxonLabel("", true, "2.2", "", `.${NBSP}`), `2.2.${NBSP}`);
  assert.equal(taxonLabel("Note", false, "", "", `.${NBSP}`), `Note.${NBSP}`);
  assert.equal(taxonLabel("", false, "", "", `.${NBSP}`), "");
  assert.equal(taxonLabel("§", false, "", "[x]", ""), `§${NBSP}[x]`);
});

/** A random section tree with unique refs. */
const trees = (): fc.Arbitrary<SectionSpec<string>> => {
  let next = 0;
  const node = (depth: number): fc.Arbitrary<SectionSpec<string>> =>
    fc.record({
      unnumbered: fc.boolean(),
      main: depth === 0 ? fc.constant([]) : fc.array(fc.constant(null).chain(() => node(depth - 1)), { maxLength: 4 }),
    }).map(({ unnumbered, main }) => ({ ref: `s${next++}`, unnumbered, number: "", main, back: [] }));
  return node(3);
};

test("moving a section to the front of its container gives the counted sections 1, 2, 3 in the new order", () => {
  fc.assert(fc.property(trees(), (root) => {
    const first = root.main.at(-1);
    if (first === undefined) return;
    const moved: SectionSpec<string> = { ...root, main: [first, ...root.main.slice(0, -1)] };
    const facts = numberSections(moved);
    const counted = moved.main.filter((c) => !c.unnumbered).map((c) => facts.get(c.ref)!.structural);
    assert.deepEqual(counted, counted.map((_, i) => String(i + 1)));
  }));
});
