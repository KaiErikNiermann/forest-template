/**
 * corpus-edits.ts — check the page editor's inserts, deletes, frontmatter
 * edits (TASK-1.16) and typing rewrites (TASK-1.21: split, merge, indent,
 * outdent) against forester on every tree in the forest.
 *
 * For each `trees/*.tree` it samples, with a seeded generator, insertions of
 * every catalogue element on every side of every movable node
 * (insertions.ts), deletions of movable nodes (editor.ts remove), and title
 * and taxon edits of the file's own and its inline subtrees' frontmatter
 * (frontmatter-edit.ts), with values that include math, markup, Unicode,
 * newlines and nothing at all. Every result is written under
 * `.scratch/prose-corpus-edits/`, re-parsed by forester in batches, and
 * checked:
 *
 *   - forester parses it, and it breaks no more schema rules than the tree did;
 *   - it reads back as intended: an insertion is the tree with the new node of
 *     the catalogue's kind at the offered place, a deletion is the tree without
 *     the node (and only whitespace went with it), a field edit changes that
 *     field and nothing else in the tree's shape;
 *   - it goes back: deleting what was inserted, and setting a field back to
 *     what it was (or to nothing, when it was missing), give the original bytes.
 *
 * A value the field check refuses must be one that would break the file; a
 * value it lets through must never be refused afterwards. Exit code 1 on any
 * failure, else 0.
 *
 * Usage:
 *   pnpm exec tsx src/build/prose/corpus-edits.ts [PER_TREE]   # default 12 of each
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findNode, parentOf, walk, type AstNode } from "./ast";
import { makeRng, mergeText, parseBatches, ROOT, shapeAt, shapeOf, stripId, tally, type MutableShape, type Shape } from "./corpus";
import { remove } from "./editor";
import { indent, merge, outdent, split, TEXT_BLOCKS } from "./typing";
import { FOREST_SCHEMA as SCHEMA } from "./forest-schema";
import { normalise, readField, setField, valueProblem, type Field } from "./frontmatter-edit";
import { fromSyntax, type SyntaxFile } from "./from-syntax";
import { INSERTABLES, insertionsAt, planInsertion, SIDES, type Side } from "./insertions";
import { ruleOf, violations } from "./schema";

const TREES_DIR = "trees";
const OUT_DIR = path.join(ROOT, ".scratch/prose-corpus-edits");
const DEFAULT_PER_TREE = 12;
const SEED = 20_261_128;

/** Field values: ordinary, markup the checks must let through, and values that would break the file. */
const VALUES: readonly string[] = [
  "New title", "Ünïcødé 𝔸 title", "#{[0,1)}", String.raw`\em{x} and #{\alpha}`, "", "(paired) [ok]",
  String.raw`50\%`, "two\n  lines", "a } b", "x % y", "(open", "trailing\\", "Definition",
];

type Job =
  | { readonly op: "insert"; readonly file: string; readonly out: string; readonly src: string; readonly edited: string; readonly base: Shape; readonly baseViolations: number; readonly nodeId: string; readonly kind: string; readonly label: string }
  | { readonly op: "remove"; readonly file: string; readonly out: string; readonly src: string; readonly edited: string; readonly base: Shape; readonly baseViolations: number; readonly nodeId: string; readonly nodeText: string; readonly cut: { readonly start: number; readonly end: number }; readonly label: string }
  | { readonly op: "typing"; readonly file: string; readonly out: string; readonly src: string; readonly edited: string; readonly base: Shape; readonly baseViolations: number; readonly rewrite: Rewrite; readonly focus: string; readonly focusKind: string; readonly join: number | null; readonly carried: boolean; readonly label: string }
  | { readonly op: "field"; readonly file: string; readonly out: string; readonly src: string; readonly edited: string; readonly base: Shape; readonly baseViolations: number; readonly sectionId: string; readonly field: Field; readonly value: string; readonly was: string | null; readonly original: AstNode; readonly label: string };

type Rewrite = "split" | "merge" | "indent" | "outdent";

interface Sampling {
  readonly jobs: Job[];
  readonly refused: Map<string, number>;
  /** Field values refused for no reason the value check gives, or let through though they would break the file. */
  readonly fieldCheckFailures: string[];
}

const movables = (root: AstNode): AstNode[] => {
  const found: AstNode[] = [];
  walk(root, (n, parent) => { if (parent !== null && ruleOf(SCHEMA, n.kind).movable) found.push(n); });
  return found;
};

const sections = (root: AstNode): AstNode[] => {
  const found: AstNode[] = [root];
  walk(root, (n) => { if (n.kind === "subtree" && n.body !== null) found.push(n); });
  return found;
};

/** `shape` without the child at `id` (a path from the root), text runs merged. */
const without = (shape: Shape, id: string): Shape => {
  const copy = structuredClone(shape) as MutableShape;
  const parent = shapeAt(copy, id.slice(0, id.lastIndexOf(".")));
  parent[1].splice(Number(id.slice(id.lastIndexOf(".") + 1)), 1);
  return mergeText(copy);
};

/** `shape` with section `id`'s `field` child taken out, when it has one. */
const withoutField = (root: AstNode, shape: Shape, id: string, field: Field): Shape => {
  const node = findNode(root, id)?.children.find((c) => c.kind === field);
  return node === undefined ? mergeText(structuredClone(shape) as MutableShape) : without(shape, node.id);
};

interface Tree { readonly file: string; readonly src: string; readonly ast: AstNode; readonly base: Shape; readonly baseViolations: number }

/** The catalogue elements sampled: not those taking an address, whose argument must name a real tree (e2e/specs/transclude.spec.ts covers them). */
const SAMPLED_INSERTABLES = INSERTABLES.filter((i) => i.takes === undefined);

const sampleInserts = (t: Tree, perTree: number, rng: (n: number) => number, into: Sampling, emit: (job: Job) => void): void => {
  const nodes = movables(t.ast);
  for (let k = 0; k < perTree && nodes.length > 0; k += 1) {
    const node = nodes[rng(nodes.length)]!;
    const side: Side = SIDES[rng(SIDES.length)]!;
    const item = SAMPLED_INSERTABLES[rng(SAMPLED_INSERTABLES.length)]!;
    const offer = insertionsAt(SCHEMA, t.ast, t.src, node.id, [side]).find((i) => i.name === item.name);
    const plan = planInsertion(SCHEMA, t.ast, t.src, node.id, item.name, side);
    if (!plan.result.ok || offer === undefined) {
      tally(into.refused, `insert: ${plan.result.ok ? "not offered" : stripId(plan.result.reason)}`);
      continue;
    }
    emit({ op: "insert", file: t.file, out: "", src: t.src, edited: plan.result.source, base: t.base, baseViolations: t.baseViolations, nodeId: `${offer.targetId}.${offer.index}`, kind: item.kind, label: `\\${item.name} ${side} ${node.kind} ${node.id}` });
  }
};

const sampleRemoves = (t: Tree, perTree: number, rng: (n: number) => number, into: Sampling, emit: (job: Job) => void): void => {
  const nodes = movables(t.ast);
  for (let k = 0; k < perTree && nodes.length > 0; k += 1) {
    const node = nodes[rng(nodes.length)]!;
    const result = remove(SCHEMA, t.ast, t.src, node.id);
    if (!result.ok) { tally(into.refused, `remove: ${stripId(result.reason)}`); continue; }
    const [cut] = result.splices;
    if (cut === undefined || result.splices.length !== 1 || cut.text !== "") { tally(into.refused, "remove: not one cut"); continue; }
    emit({ op: "remove", file: t.file, out: "", src: t.src, edited: result.source, base: t.base, baseViolations: t.baseViolations, nodeId: node.id, nodeText: t.src.slice(node.range.start, node.range.end), cut: { start: cut.start, end: cut.end }, label: `remove ${node.kind} ${node.id}` });
  }
};

const sampleFields = (t: Tree, perTree: number, rng: (n: number) => number, into: Sampling, emit: (job: Job) => void): void => {
  const all = sections(t.ast);
  for (let k = 0; k < perTree; k += 1) {
    const section = all[rng(all.length)]!;
    const field: Field = rng(2) === 0 ? "title" : "taxon";
    const value = VALUES[rng(VALUES.length)]!;
    const label = `${field} of ${section.id} := ${JSON.stringify(value)}`;
    const breaks = valueProblem(normalise(value)) !== null;
    const result = setField(SCHEMA, t.ast, t.src, section.id, field, value);
    if (!result.ok) {
      tally(into.refused, `field: ${result.reason.split(":")[0]!}`);
      // Refused: for a value that would break the file, or a field not written as one argument; nothing else.
      if (!breaks && !result.reason.includes("not written as one braced argument")) into.fieldCheckFailures.push(`${t.file}: ${label} refused: ${result.reason}`);
      continue;
    }
    if (breaks) { into.fieldCheckFailures.push(`${t.file}: ${label} was let through`); continue; }
    if (result.splices.length === 0) continue;
    emit({ op: "field", file: t.file, out: "", src: t.src, edited: result.source, base: t.base, baseViolations: t.baseViolations, sectionId: section.id, field, value, was: readField(t.ast, t.src, section.id, field)?.value ?? null, original: t.ast, label });
  }
};

/** Offsets inside `node`'s own text (in a #text child, or at its body's ends) where Enter may split it. */
const splitPoints = (node: AstNode): number[] => {
  if (node.body === null) return [];
  const points = [node.body.start, node.body.end];
  for (const c of node.children) if (c.kind === "#text") for (let at = c.range.start; at <= c.range.end; at += 1) points.push(at);
  return points;
};

const applyRewrite = (rewrite: Rewrite, t: Tree, node: AstNode, rng: (n: number) => number): ReturnType<typeof split> => {
  switch (rewrite) {
    case "split": {
      const points = splitPoints(node);
      return split(SCHEMA, t.ast, t.src, node.id, points[rng(points.length)] ?? -1);
    }
    case "merge": { return merge(SCHEMA, t.ast, t.src, node.id); }
    case "indent": { return indent(SCHEMA, t.ast, t.src, node.id); }
    case "outdent": { return outdent(SCHEMA, t.ast, t.src, node.id); }
  }
};

/** Enter, Backspace, Tab and Shift+Tab on sampled paragraphs and items (typing.ts). */
const sampleTyping = (t: Tree, perTree: number, rng: (n: number) => number, into: Sampling, emit: (job: Job) => void): void => {
  const blocks: AstNode[] = [];
  walk(t.ast, (n, parent) => { if (parent !== null && TEXT_BLOCKS.has(n.kind)) blocks.push(n); });
  const rewrites: readonly Rewrite[] = ["split", "merge", "indent", "outdent"];
  for (let k = 0; k < perTree && blocks.length > 0; k += 1) {
    const node = blocks[rng(blocks.length)]!;
    const rewrite = rewrites[rng(rewrites.length)]!;
    const out = applyRewrite(rewrite, t, node, rng);
    if (!out.result.ok || out.focus === null) { tally(into.refused, `${rewrite}: ${out.result.ok ? "no focus" : stripId(out.result.reason)}`); continue; }
    emit({ op: "typing", file: t.file, out: "", src: t.src, edited: out.result.source, base: t.base, baseViolations: t.baseViolations, rewrite, focus: out.focus, focusKind: node.kind, join: out.join ?? null, carried: rewrite === "outdent" && parentOf(t.ast, node.id)?.children.at(-1) !== node, label: `${rewrite} ${node.kind} ${node.id}` });
  }
};

/** The edits sampled from one tree, written out for forester; `count` numbers the files across trees. */
const sampleTree = (entry: SyntaxFile & { ok: true }, perTree: number, rng: (n: number) => number, into: Sampling, count: () => number): void => {
  const src = readFileSync(path.join(ROOT, entry.file), "utf8");
  const ast = fromSyntax(SCHEMA, entry.code, src);
  const t: Tree = { file: entry.file, src, ast, base: shapeOf(ast, src), baseViolations: violations(SCHEMA, ast).length };
  const emit = (job: Job): void => {
    const out = path.join(OUT_DIR, `${count()}.tree`);
    writeFileSync(out, job.edited);
    into.jobs.push({ ...job, out });
  };
  sampleInserts(t, perTree, rng, into, emit);
  sampleRemoves(t, perTree, rng, into, emit);
  sampleFields(t, perTree, rng, into, emit);
  sampleTyping(t, perTree, rng, into, emit);
};

const same = (a: Shape, b: Shape): boolean => JSON.stringify(a) === JSON.stringify(b);

type JobOf<O extends Job["op"]> = Extract<Job, { readonly op: O }>;

const checkInsert = (job: JobOf<"insert">, after: AstNode, shape: Shape): string | null => {
  const node = findNode(after, job.nodeId);
  if (node?.kind !== job.kind) return `expected a ${job.kind} at ${job.nodeId}, found ${node?.kind ?? "nothing"}`;
  if (!same(without(shape, job.nodeId), mergeText(structuredClone(job.base) as MutableShape))) return "the rest of the tree changed shape";
  const back = remove(SCHEMA, after, job.edited, job.nodeId);
  return back.ok && back.source === job.src ? null : `deleting it does not give back the original (${back.ok ? "bytes differ" : back.reason})`;
};

const checkRemove = (job: JobOf<"remove">, shape: Shape): string | null => {
  if (!same(shape, without(job.base, job.nodeId))) return "the tree without the node reads back differently";
  // One cut, holding the node and only whitespace besides.
  const gone = job.src.slice(job.cut.start, job.cut.end);
  if (job.edited !== job.src.slice(0, job.cut.start) + job.src.slice(job.cut.end)) return "the result is not the source with one cut";
  return gone.trim() === job.nodeText.trim() ? null : `more than the node and whitespace went: ${JSON.stringify(gone.slice(0, 80))}`;
};

const checkField = (job: JobOf<"field">, after: AstNode, shape: Shape): string | null => {
  const read = readField(after, job.edited, job.sectionId, job.field)?.value ?? "";
  if (read !== normalise(job.value)) return `the ${job.field} reads back as ${JSON.stringify(read)}`;
  if (!same(withoutField(after, shape, job.sectionId, job.field), withoutField(job.original, job.base, job.sectionId, job.field))) return "something besides the field changed";
  const back = setField(SCHEMA, after, job.edited, job.sectionId, job.field, job.was ?? "");
  if (!back.ok) return `setting it back is refused: ${back.reason}`;
  // A field removed and written again goes where new fields go, not always where it was: its value comes back, not its place.
  if (job.was !== null && normalise(job.value) === "") return readField(after, job.edited, job.sectionId, job.field) === null ? null : "the field was not removed";
  return back.source === job.src ? null : "setting it back does not give the original bytes";
};

/** `s` without any whitespace: what a typing rewrite and its inverse must agree on (they may move spaces and line breaks). */
const ink = (s: string): string => s.replaceAll(/\s+/g, "");

/** `s` as the text it reads: no white space and no list or item braces. */
const reading = (s: string): string => ink(s).replaceAll(/\\(?:ul|ol|li)\{|\}/g, "");

/** The rewrite that undoes `job`'s, applied to its result. */
const inverse = (job: JobOf<"typing">, after: AstNode): ReturnType<typeof split> => {
  switch (job.rewrite) {
    case "split": { return merge(SCHEMA, after, job.edited, job.focus); }
    case "merge": { return split(SCHEMA, after, job.edited, job.focus, job.join ?? -1); }
    case "indent": { return outdent(SCHEMA, after, job.edited, job.focus); }
    case "outdent": { return indent(SCHEMA, after, job.edited, job.focus); }
  }
};

const checkTyping = (job: JobOf<"typing">, after: AstNode): string | null => {
  const focus = findNode(after, job.focus);
  if (focus?.kind !== job.focusKind) return `expected a ${job.focusKind} at ${job.focus}, found ${focus?.kind ?? "nothing"}`;
  // An outdent that took the items after it along has no inverse among the rewrites (Tab nests one item): the text and its order must be the same, only the lists' structure moved.
  if (job.carried) return reading(job.edited) === reading(job.src) ? null : "the reading order of the text changed";
  const back = inverse(job, after);
  if (!back.result.ok) return `undoing it is refused: ${back.result.reason}`;
  return ink(back.result.source) === ink(job.src) ? null : "undoing it does not give back the original text";
};

/** What is wrong with `job`'s result as forester read it back, or null. */
const problem = (job: Job, reparsed: SyntaxFile): string | null => {
  if (!reparsed.ok) return `forester refuses it: ${reparsed.error.slice(0, 160)}`;
  const after = fromSyntax(SCHEMA, reparsed.code, job.edited);
  const broken = violations(SCHEMA, after);
  if (broken.length > job.baseViolations) return `breaks schema rules: ${broken.join("; ").slice(0, 200)}`;
  const shape = shapeOf(after, job.edited);
  if (job.op === "insert") return checkInsert(job, after, shape);
  if (job.op === "remove") return checkRemove(job, shape);
  if (job.op === "typing") return checkTyping(job, after);
  return checkField(job, after, shape);
};

const parsePerTree = (arg: string | undefined): number => {
  if (arg === undefined || arg === "") return DEFAULT_PER_TREE;
  const n = Number(arg);
  if (!Number.isInteger(n) || n < 1) throw new Error(`per-tree count must be a positive integer, got "${arg}"`);
  return n;
};

/** Trees sampled, re-parsed and checked together: all at once held every re-parse in memory (out of heap at 40 a tree). */
const TREES_PER_ROUND = 16;

const main = (): number => {
  const perTree = parsePerTree(process.argv[2]);
  const files = readdirSync(path.join(ROOT, TREES_DIR)).filter((f) => f.endsWith(".tree")).sort().map((f) => `${TREES_DIR}/${f}`);
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  const rng = makeRng(SEED);
  const refused = new Map<string, number>();
  const fieldCheckFailures: string[] = [];
  const failures: string[] = [];
  const checked = { insert: 0, remove: 0, field: 0, typing: 0 };
  const typingBy: Record<Rewrite, number> = { split: 0, merge: 0, indent: 0, outdent: 0 };
  let written = 0;
  for (let i = 0; i < files.length; i += TREES_PER_ROUND) {
    const round: Sampling = { jobs: [], refused, fieldCheckFailures };
    for (const entry of parseBatches(files.slice(i, i + TREES_PER_ROUND))) {
      if (entry.ok) sampleTree(entry, perTree, rng, round, () => (written += 1));
    }
    const reparsed = parseBatches(round.jobs.map((j) => path.relative(ROOT, j.out)));
    for (const [k, job] of round.jobs.entries()) {
      checked[job.op] += 1;
      if (job.op === "typing") typingBy[job.rewrite] += 1;
      const why = problem(job, reparsed[k]!);
      // A file that passed is not kept; one that failed stays for a look.
      if (why === null) rmSync(job.out);
      else failures.push(`${job.file} ${job.label} (${path.relative(ROOT, job.out)}): ${why}`);
    }
  }
  console.log(JSON.stringify({
    trees: files.length,
    checked,
    typingBy,
    failures: failures.length,
    fieldCheckFailures: fieldCheckFailures.length,
    refused: Object.fromEntries(refused),
  }, null, 2));
  for (const f of [...failures, ...fieldCheckFailures].slice(0, 40)) console.log("FAIL", f);
  return failures.length + fieldCheckFailures.length === 0 ? 0 : 1;
};

process.exitCode = main();
