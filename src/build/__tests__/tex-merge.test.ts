/**
 * mergeTexEdit over the forest's own formulas. MathLive writes a formula back
 * in its own spelling (src/probe-mathlive-respell.ts); the helper below
 * writes the canonical spelling the same way, so a formula "as MathLive
 * returns it" can be made without a browser. Properties: giving a formula
 * back unedited changes nothing, and after a one-token edit every token
 * outside the edit keeps the author's spelling.
 */
import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import fc from "fast-check";
import { forestFormulas } from "../../lib/formula-corpus";
import { mathSourceProblem, mergeTexEdit, texTokens } from "../source-span";
import { canonicalTokens, type CanonicalToken } from "../tex-canonical";

const TREES = path.resolve(__dirname, "../../../trees");
const MAX_TOKENS = 600;
const EDIT = String.raw`\zzz`;

/** Every distinct formula in the forest. */
const FORMULAS = forestFormulas(TREES);

/** Formulas that are balanced and small enough for the merge to run. */
const CORPUS: readonly string[] = FORMULAS.filter(
  (f) => mathSourceProblem(f) === null && !f.includes(EDIT) && texTokens(f).tokens.length <= MAX_TOKENS,
);

/** The formula as MathLive writes it: every brace the canonical spelling has, no spacing. */
const respell = (keys: readonly string[]): string =>
  keys.reduce((out, key) => out + (/\\[A-Za-z]+$/.test(out) && /^[A-Za-z]/.test(key) ? " " : "") + key, "");

/**
 * Real tokens a one-token edit can hit: a letter or digit, not part of an
 * environment's name, not inside a group the author left unbraced (an edit
 * there makes the merge write the braces, which the unit tests cover), and
 * the only token with its spelling (a diff cannot say which of two equal
 * tokens an edit hit).
 */
const plain = (tokens: readonly CanonicalToken[]): readonly number[] => {
  let unbraced = 0;
  const counts = new Map<string, number>();
  for (const t of tokens) counts.set(t.key, (counts.get(t.key) ?? 0) + 1);
  return tokens.flatMap((t, i) => {
    if (t.raw === "" && t.key === "{") unbraced += 1;
    if (t.raw === "" && t.key === "}") unbraced -= 1;
    const inName = tokens[i - 1]?.key === "{" || tokens[i + 1]?.key === "}";
    return unbraced === 0 && counts.get(t.key) === 1 && t.raw !== "" && /^[A-Za-z0-9]$/.test(t.key) && !inName ? [i] : [];
  });
};

const written = (tokens: readonly CanonicalToken[]): string => tokens.map((t) => t.lead + t.raw).join("");

// Not a count of this forest's formulas: a forest made from the template has a few hundred, this one thousands.
// The filter keeps 4869 of 4875 here and 213 of 213 in a new forest (2026-12-04).
test("the corpus is there to draw from: the forest's formulas, nearly all of them kept", () => {
  assert.ok(FORMULAS.length > 0, "no formulas found in the forest's trees");
  assert.ok(CORPUS.length >= 0.95 * FORMULAS.length, `kept ${String(CORPUS.length)} of ${String(FORMULAS.length)} formulas`);
});

test("a formula given back in MathLive's spelling, unedited, comes out as the author wrote it", () => {
  fc.assert(fc.property(fc.constantFrom(...CORPUS), (formula) => {
    const keys = canonicalTokens(texTokens(formula).tokens).map((t) => t.key);
    assert.equal(mergeTexEdit(formula, respell(keys)), formula);
  }), { numRuns: 400 });
});

test("after a one-token edit, every token outside it keeps the author's spelling", () => {
  fc.assert(fc.property(fc.constantFrom(...CORPUS), fc.nat(), fc.constantFrom("replace", "delete", "insert"), (formula, pick, kind) => {
    const tokens = canonicalTokens(texTokens(formula).tokens);
    const spots = plain(tokens);
    fc.pre(spots.length > 0);
    const at = spots[pick % spots.length]!;
    const keys = tokens.map((t) => t.key);
    const head = keys.slice(0, at);
    const tail = keys.slice(at + 1);
    const edited = kind === "replace" ? [...head, EDIT, ...tail] : (kind === "delete" ? [...head, ...tail] : [...head, keys[at]!, EDIT, ...tail]);
    const merged = mergeTexEdit(formula, respell(edited));
    const before = written(tokens.slice(0, at + (kind === "insert" ? 1 : 0)));
    const after = written(tokens.slice(at + 1));
    assert.ok(merged.startsWith(before), `kept before the edit: ${before} | ${merged}`);
    assert.ok(merged.endsWith(after), `kept after the edit: ${after} | ${merged}`);
    assert.equal(kind === "delete" ? !merged.includes(EDIT) : merged.includes(EDIT), true);
  }), { numRuns: 1500 });
});
