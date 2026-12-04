/** Diffs a formula against what MathLive read back, as hunks of TeX tokens, and names the kind of each. */
import { ALL_RULES, canonicalTokens, type CanonicalRule } from "../build/tex-canonical";
import { texTokens } from "../build/source-span";

export interface Respelling {
  readonly original: string;
  readonly readBack: string;
  readonly before: string;
  readonly after: string;
}

export interface RespellingClass {
  readonly name: string;
  readonly count: number;
  readonly example: string;
}

export interface RespellingReport {
  readonly total: number;
  /** Formulas whose tokens differ from what MathLive reads back. */
  readonly respelled: number;
  /** Of those, the ones the rules make equal. */
  readonly settled: number;
  readonly classes: readonly RespellingClass[];
  /** Formulas still unequal under every rule, and their differing runs. */
  readonly residual: number;
  readonly hunks: readonly Respelling[];
}

interface Pair {
  readonly original: string;
  readonly readBack: string;
}

/** The runs of tokens that differ between `a` and `b` (LCS on token text). */
export const tokenHunks = (a: readonly string[], b: readonly string[]): readonly { readonly before: string; readonly after: string }[] => {
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const hunks: { before: string; after: string }[] = [];
  let del: string[] = [];
  let ins: string[] = [];
  const flush = (): void => {
    if (del.length > 0 || ins.length > 0) hunks.push({ before: del.join(" "), after: ins.join(" ") });
    del = [];
    ins = [];
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { flush(); i += 1; j += 1; }
    else if (i < n && (j === m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) { del.push(a[i]!); i += 1; }
    else { ins.push(b[j]!); j += 1; }
  }
  flush();
  return hunks;
};

const keysOf = (tex: string, rules: ReadonlySet<CanonicalRule>): readonly string[] => canonicalTokens(texTokens(tex).tokens, rules).map((t) => t.key);

const sameKeys = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((k, i) => k === b[i]);

/** Whether the two spellings are the same tokens once `rules` are applied to both. */
export const equalUnder = (pair: Pair, rules: ReadonlySet<CanonicalRule>): boolean => sameKeys(keysOf(pair.original, rules), keysOf(pair.readBack, rules));

/**
 * What respelling there is. A rule's count is the formulas that are equal
 * with every rule on and unequal with that one rule off, so it is the formulas
 * that need the rule, however many rules a formula needs together.
 */
export const classifyRespellings = (pairs: readonly Pair[]): RespellingReport => {
  const none = new Set<CanonicalRule>();
  const respelled = pairs.filter((p) => !equalUnder(p, none));
  const settled = respelled.filter((p) => equalUnder(p, ALL_RULES));
  const classes = [...ALL_RULES].map((rule) => {
    const without = new Set([...ALL_RULES].filter((r) => r !== rule));
    const needing = settled.filter((p) => !equalUnder(p, without));
    return { name: rule, count: needing.length, example: needing[0]?.original.replaceAll(/\s+/g, " ").slice(0, 80) ?? "" };
  }).sort((x, y) => y.count - x.count);
  const residual = respelled.filter((p) => !equalUnder(p, ALL_RULES));
  const hunks = residual.flatMap((p) => tokenHunks(keysOf(p.original, ALL_RULES), keysOf(p.readBack, ALL_RULES)).map((h) => ({ ...p, ...h })));
  return { total: pairs.length, respelled: respelled.length, settled: settled.length, classes, residual: residual.length, hunks };
};
