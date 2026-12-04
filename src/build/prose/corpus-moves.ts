/**
 * corpus-moves.ts — check the prose editor's moves against forester on every
 * tree in the forest.
 *
 * For each `trees/*.tree` it builds the editor tree from `forester query
 * syntax`, samples up to N legal moves with a seeded generator, applies each
 * with `move()` and writes the result under `.scratch/prose-corpus/`. All
 * results are re-parsed by forester in batches, and each is checked three ways:
 * forester still parses it, the re-parsed shape equals the expected shape (leaf
 * text with whitespace collapsed, adjacent text runs merged), and the reverse
 * move restores the original bytes. The reverse check is skipped when the moved
 * node sat between two inline siblings, since the editor refuses moving it back
 * into a line of text.
 *
 * A reversal refused with "may not contain" is expected: the tree holds stray
 * structure that was moved out and may not go back in. It is reported apart
 * from unexpected reversal failures. Exit code is 1 when a parse failure, a
 * shape failure or an unexpected reversal failure occurred, else 0.
 *
 * Usage:
 *   pnpm exec tsx src/build/prose/corpus-moves.ts [PER_TREE]   # default 25
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findNode, isWithin, walk, type AstNode } from "./ast";
import { childIndent, indentAt, move } from "./editor";
import { lastIndex, makeRng, mergeText, parentId, parseBatches, ROOT, shapeAt, shapeOf, stripId, tally, type MutableShape, type Shape } from "./corpus";
import { fromSyntax, type SyntaxFile } from "./from-syntax";
import { FOREST_SCHEMA as SCHEMA } from "./forest-schema";
import { allows, ruleOf } from "./schema";

const TREES_DIR = "trees";
const OUT_DIR = path.join(ROOT, ".scratch/prose-corpus");
const DEFAULT_PER_TREE = 25;
const SEED = 12_345;
/**
 * Failures that are not editor bugs. A refusal by the schema, and a reversal
 * whose original indentation the editor cannot know: a move gives a node the
 * indentation of its new container and keeps the bytes of a node whose lines
 * do not sit under its own indent, so a node written off its container's
 * convention (a root-level block indented by two, a verbatim body at column
 * 0) comes back reindented. See `indentIsConventional`.
 */
const EXPECTED_REFUSAL = /may not contain|original indentation is not conventional/;


interface Candidate {
  readonly id: string;
  readonly targetId: string;
  readonly index: number;
}

interface Job extends Candidate {
  readonly file: string;
  readonly out: string;
  readonly src: string;
  readonly edited: string;
  readonly expected: Shape;
  readonly betweenInline: boolean;
  /** Whether the node was written with its container's indentation and every line under its own indent. */
  readonly conventional: boolean;
}

type Reversal =
  | { readonly kind: "restored" | "skipped" }
  | { readonly kind: "failed"; readonly reason: string };

interface Summary {
  readonly trees: number;
  readonly legalMoves: number;
  readonly sampled: number;
  readonly parseFail: number;
  readonly shapeFail: number;
  readonly reversalSkipped: number;
  readonly reversalExpectedFail: number;
  readonly reversalUnexpectedFail: number;
  readonly refused: Readonly<Record<string, number>>;
  readonly reversalFailReasons: Readonly<Record<string, number>>;
}

/** The shape the document should read back as once the move has been applied. */
const expectedShape = (shape: Shape, move_: Candidate): Shape => {
  const copy = structuredClone(shape) as MutableShape;
  const parent = shapeAt(copy, parentId(move_.id));
  const from = lastIndex(move_.id);
  const target = shapeAt(copy, move_.targetId); // resolved before the splice shifts indices
  const [moved] = parent[1].splice(from, 1);
  const at = target === parent && move_.index > from ? move_.index - 1 : move_.index;
  target[1].splice(at, 0, moved!);
  return mergeText(copy);
};

// --- Sampling ---

const containers = (root: AstNode): AstNode[] => {
  const found: AstNode[] = [];
  walk(root, (n) => {
    if (n.body !== null && ruleOf(SCHEMA, n.kind).contains !== null) found.push(n);
  });
  return found;
};

const slotsFor = (node: AstNode, parent: AstNode, targets: readonly AstNode[]): Candidate[] => {
  const from = parent.children.indexOf(node);
  const found: Candidate[] = [];
  for (const t of targets) {
    if (isWithin(t.id, node.id) || !allows(SCHEMA, t.kind, node.kind)) continue;
    for (let i = 0; i <= t.children.length; i += 1) {
      if (t.id === parent.id && (i === from || i === from + 1)) continue;
      found.push({ id: node.id, targetId: t.id, index: i });
    }
  }
  return found;
};

const legalMoves = (root: AstNode): Candidate[] => {
  const targets = containers(root);
  const found: Candidate[] = [];
  walk(root, (n, parent) => {
    if (parent !== null && ruleOf(SCHEMA, n.kind).movable) found.push(...slotsFor(n, parent, targets));
  });
  return found;
};

/**
 * Whether the node `id` sits at the indentation its siblings use and none of
 * its continuation lines is left of that indent (a verbatim body at column 0
 * is). Only such a node is guaranteed to come back byte for byte.
 */
const indentIsConventional = (root: AstNode, id: string, src: string): boolean => {
  const node = findNode(root, id);
  const parent = findNode(root, parentId(id));
  if (node === null || parent === null) return true;
  const own = indentAt(src, node.range.start);
  const siblings = parent.children.filter((c) => c.id !== id);
  const convention = childIndent(src, siblings);
  if (convention !== null && convention !== own) return false;
  const lines = src.slice(node.range.start, node.range.end).split("\n").slice(1);
  return lines.every((line) => line.trim() === "" || line.startsWith(own));
};

const isInline = (node: AstNode | undefined): boolean => node !== undefined && ruleOf(SCHEMA, node.kind).flow === "inline";

const sitsBetweenInline = (root: AstNode, id: string): boolean => {
  const siblings = findNode(root, parentId(id))?.children ?? [];
  const at = lastIndex(id);
  return isInline(siblings[at - 1]) && isInline(siblings[at + 1]);
};

interface Sampling {
  readonly jobs: Job[];
  legalMoves: number;
  readonly refused: Map<string, number>;
}

const sampleTree = (entry: SyntaxFile & { ok: true }, perTree: number, rng: (n: number) => number, into: Sampling): void => {
  const src = readFileSync(path.join(ROOT, entry.file), "utf8");
  const ast = fromSyntax(SCHEMA, entry.code, src);
  const baseShape = shapeOf(ast, src);
  const candidates = legalMoves(ast);
  into.legalMoves += candidates.length;
  for (let k = 0; k < Math.min(perTree, candidates.length); k += 1) {
    const pick = candidates[rng(candidates.length)]!;
    const result = move(SCHEMA, ast, src, pick.id, pick.targetId, pick.index);
    if (!result.ok) {
      tally(into.refused, stripId(result.reason));
      continue;
    }
    const out = path.join(OUT_DIR, `${path.basename(entry.file, ".tree")}-${k}.tree`);
    writeFileSync(out, result.source);
    into.jobs.push({
      ...pick,
      file: entry.file,
      out,
      src,
      edited: result.source,
      expected: expectedShape(baseShape, pick),
      betweenInline: sitsBetweenInline(ast, pick.id),
      conventional: indentIsConventional(ast, pick.id, src),
    });
  }
};

const sample = (files: readonly string[], perTree: number): Sampling => {
  const rng = makeRng(SEED);
  const into: Sampling = { jobs: [], legalMoves: 0, refused: new Map() };
  for (const entry of parseBatches(files)) {
    if (entry.ok) sampleTree(entry, perTree, rng, into);
  }
  return into;
};

// --- Reversal ---

interface Placement {
  readonly nodeId: string;
  readonly backParent: string;
  readonly backIndex: number;
}

/** Shift the leading index under `base` for the node that left `from` or arrived at `landed`. */
const shiftFirst = (id: string, base: string, shift: (first: number) => number): string => {
  const rest = id.slice(base.length + 1).split(".");
  rest[0] = String(shift(Number(rest[0])));
  return `${base}.${rest.join(".")}`;
};

/** Where the moved node sits after the move, and where the reverse move sends it. */
const placementOf = (job: Job): Placement => {
  const fromParent = parentId(job.id);
  const from = lastIndex(job.id);
  const sameParent = job.targetId === fromParent;
  let target = job.targetId;
  if (!sameParent && job.targetId.startsWith(`${fromParent}.`)) {
    target = shiftFirst(job.targetId, fromParent, (first) => (first > from ? first - 1 : first));
  }
  const landed = sameParent && job.index > from ? job.index - 1 : job.index;
  let backParent = fromParent;
  if (!sameParent && fromParent.startsWith(`${target}.`)) {
    backParent = shiftFirst(fromParent, target, (first) => (first >= landed ? first + 1 : first));
  }
  return {
    nodeId: `${target}.${landed}`,
    backParent,
    backIndex: sameParent && from > landed ? from + 1 : from,
  };
};

const reverse = (job: Job, edited: AstNode): Reversal => {
  if (job.betweenInline) return { kind: "skipped" };
  const place = placementOf(job);
  if (findNode(edited, place.nodeId) === null) return { kind: "failed", reason: "node missing after move" };
  const back = move(SCHEMA, edited, job.edited, place.nodeId, place.backParent, place.backIndex);
  if (!back.ok) return { kind: "failed", reason: stripId(back.reason) };
  if (back.source === job.src) return { kind: "restored" };
  writeFileSync(`${job.out}.back`, back.source);
  return { kind: "failed", reason: job.conventional ? "bytes differ" : "bytes differ, original indentation is not conventional" };
};

// --- Checks ---

interface Verdict {
  readonly parse: boolean;
  readonly shape: boolean;
  readonly reversal: Reversal;
}

const SKIPPED: Reversal = { kind: "skipped" };

const check = (job: Job, reparsed: SyntaxFile): Verdict => {
  if (!reparsed.ok) {
    console.log("PARSE FAIL", job.file, job.id, "->", job.targetId, job.index, reparsed.error.slice(0, 200));
    return { parse: false, shape: true, reversal: SKIPPED };
  }
  const ast = fromSyntax(SCHEMA, reparsed.code, job.edited);
  if (JSON.stringify(shapeOf(ast, job.edited)) !== JSON.stringify(job.expected)) {
    console.log("SHAPE FAIL", job.file, job.id, "->", job.targetId, job.index, job.out);
    return { parse: true, shape: false, reversal: SKIPPED };
  }
  const reversal = reverse(job, ast);
  if (reversal.kind === "failed" && !EXPECTED_REFUSAL.test(reversal.reason)) {
    console.log("REVERSAL FAIL", job.file, job.id, "->", job.targetId, job.index, reversal.reason, job.out);
  }
  return { parse: true, shape: true, reversal };
};

const summarise = (trees: number, sampling: Sampling, verdicts: readonly Verdict[]): Summary => {
  const reasons = new Map<string, number>();
  let skipped = 0;
  let expectedFail = 0;
  let unexpectedFail = 0;
  for (const v of verdicts) {
    if (v.reversal.kind === "skipped") skipped += 1;
    if (v.reversal.kind !== "failed") continue;
    tally(reasons, v.reversal.reason);
    if (EXPECTED_REFUSAL.test(v.reversal.reason)) expectedFail += 1;
    else unexpectedFail += 1;
  }
  return {
    trees,
    legalMoves: sampling.legalMoves,
    sampled: sampling.jobs.length,
    parseFail: verdicts.filter((v) => !v.parse).length,
    shapeFail: verdicts.filter((v) => !v.shape).length,
    reversalSkipped: skipped,
    reversalExpectedFail: expectedFail,
    reversalUnexpectedFail: unexpectedFail,
    refused: Object.fromEntries(sampling.refused),
    reversalFailReasons: Object.fromEntries(reasons),
  };
};

const parsePerTree = (arg: string | undefined): number => {
  if (arg === undefined || arg === "") return DEFAULT_PER_TREE;
  const n = Number(arg);
  if (!Number.isInteger(n) || n < 1) throw new Error(`per-tree count must be a positive integer, got "${arg}"`);
  return n;
};

const main = (): number => {
  const perTree = parsePerTree(process.argv[2]);
  const files = readdirSync(path.join(ROOT, TREES_DIR))
    .filter((f) => f.endsWith(".tree"))
    .sort()
    .map((f) => `${TREES_DIR}/${f}`);
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  const sampling = sample(files, perTree);
  const reparsed = parseBatches(sampling.jobs.map((j) => path.relative(ROOT, j.out)));
  const verdicts = sampling.jobs.map((job, i) => check(job, reparsed[i]!));
  const summary = summarise(files.length, sampling, verdicts);
  console.log(JSON.stringify(summary, null, 2));
  return summary.parseFail + summary.shapeFail + summary.reversalUnexpectedFail === 0 ? 0 : 1;
};

process.exitCode = main();
