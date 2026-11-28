/**
 * The dev server's side of the AST view: read a tree file into the view's
 * payload, and move a node in it, both on the compiler's parse of the file
 * (`forester query syntax`) through the forest schema. Node-only; used by
 * `/__dev/ast.json`, `/__dev/ast-move`, `/__dev/ast-targets`, `/__dev/ast-insertions`
 * `/__dev/ast-insert`, `/__dev/ast-remove` and `/__dev/ast-splice`.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { walk, type AstNode, type Range } from "./ast";
import { mergeSplices, move, movedRegion, remove, type EditResult } from "./editor";
import { FOREST_SCHEMA } from "./forest-schema";
import { byteOffsets, fromSyntax, type SyntaxFile } from "./from-syntax";
import { isField, normalise, readField, setField, type Field } from "./frontmatter-edit";
import { insertionsAt, isSide, planInsertion, SIDES, type Insertion, type Side } from "./insertions";
import { toView, type ViewFile, type ViewNode } from "./view";

const run = promisify(execFile);

interface Parsed {
  readonly source: string;
  readonly digest: string;
  readonly root: AstNode;
}

/** `file` relative to `root` (the forest), as the page's `data-src` spans name it. */
const parse = async (root: string, file: string): Promise<Parsed> => {
  const [bytes, { stdout }] = await Promise.all([
    readFile(`${root}/${file}`),
    // forester is expected on PATH, as for the build (promisified execFile is not flagged).
    run("forester", ["query", "syntax", file], { cwd: root, maxBuffer: 64 * 1024 * 1024 }),
  ]);
  const [entry] = JSON.parse(stdout) as SyntaxFile[];
  if (entry === undefined) throw new Error(`forester returned nothing for ${file}`);
  if (!entry.ok) throw new Error(`forester could not parse ${file}: ${entry.error}`);
  const source = bytes.toString("utf8");
  const digest = createHash("sha256").update(bytes).digest("hex");
  return { source, digest, root: fromSyntax(FOREST_SCHEMA, entry.code, source) };
};

/**
 * forester's parse of `text` as a tree file, without touching the forest: the
 * text goes to a throwaway file under build/ in the forest. Null when forester
 * refuses it.
 */
const parseText = async (root: string, text: string): Promise<AstNode | null> => {
  const base = `${root}/build/edit-check`;
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(`${base}/run-`);
  try {
    await writeFile(`${dir}/check.tree`, text);
    const { stdout } = await run("forester", ["query", "syntax", `${dir}/check.tree`], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
    const [entry] = JSON.parse(stdout) as SyntaxFile[];
    return entry?.ok === true ? fromSyntax(FOREST_SCHEMA, entry.code, text) : null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

export const loadView = async (root: string, file: string): Promise<ViewFile> => {
  const parsed = await parse(root, file);
  return toView(FOREST_SCHEMA, parsed.root, parsed.source, file, parsed.digest);
};

export interface MoveRequest {
  /** The digest of the view the move was made on. */
  readonly digest: string;
  readonly id: string;
  readonly targetId: string;
  readonly index: number;
}

/** A move as one byte splice for the dev server's writer, or why there is none. */
export type MovePlan =
  | { readonly kind: "write"; readonly start: number; readonly end: number; readonly expected: string; readonly replacement: string }
  | { readonly kind: "unchanged" }
  | { readonly kind: "stale" }
  | { readonly kind: "refused"; readonly reason: string };

export const isMoveRequest = (value: unknown): value is MoveRequest => {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r["digest"] === "string" && typeof r["id"] === "string" && typeof r["targetId"] === "string"
    && typeof r["index"] === "number" && Number.isSafeInteger(r["index"]);
};

/**
 * Plan `request` against the file as it is now: refused when stale or when the
 * schema forbids it. `moved` is where the node will sit in the new file (UTF-8
 * bytes, with the whitespace that moved with it), for finding it again.
 */
export const planMove = async (root: string, file: string, request: MoveRequest): Promise<{ readonly plan: MovePlan; readonly moved: Range | null }> => {
  const { source, digest, root: tree } = await parse(root, file);
  if (digest !== request.digest) return { plan: { kind: "stale" }, moved: null };
  const result = move(FOREST_SCHEMA, tree, source, request.id, request.targetId, request.index);
  const region = movedRegion(result);
  if (!result.ok || region === null) return { plan: toPlan(source, result), moved: null };
  const toBytes = byteOffsets(result.source);
  return { plan: toPlan(source, result), moved: { start: toBytes(region.start), end: toBytes(region.end) } };
};

/** The outermost node of `view` lying inside `bytes`: the node a move put there. */
export const nodeWithin = (view: ViewFile, bytes: Range): ViewNode | null => {
  const queue: ViewNode[] = [view.root];
  for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
    if (node !== view.root && node.bytes.start >= bytes.start && node.bytes.end <= bytes.end) return node;
    queue.push(...node.children);
  }
  return null;
};

/** An editor result as the writer's byte splice. */
const toPlan = (source: string, result: EditResult): MovePlan => {
  if (!result.ok) return { kind: "refused", reason: result.reason };
  const splice = mergeSplices(source, result.splices);
  if (splice === null) return { kind: "unchanged" };
  const toBytes = byteOffsets(source);
  return {
    kind: "write",
    start: toBytes(splice.start),
    end: toBytes(splice.end),
    expected: source.slice(splice.start, splice.end),
    replacement: splice.text,
  };
};

/** A place a node may move to: child `index` of `targetId`, as `move` counts it. */
export interface Target {
  readonly targetId: string;
  readonly index: number;
}

/**
 * Every place node `id` may move to that changes something, as the AST editor
 * decides: the page offers only these as drop targets.
 */
export const legalTargets = async (root: string, file: string, digest: string, id: string): Promise<readonly Target[] | "stale"> => {
  const { source, digest: now, root: tree } = await parse(root, file);
  if (now !== digest) return "stale";
  const containers: AstNode[] = [];
  walk(tree, (n) => { if (n.body !== null) containers.push(n); });
  return containers.flatMap((target) =>
    Array.from({ length: target.children.length + 1 }, (_, index) => ({ targetId: target.id, index }))
      .filter(({ index }) => {
        const result = move(FOREST_SCHEMA, tree, source, id, target.id, index);
        return result.ok && result.splices.length > 0;
      }));
};

export const isTargetsRequest = (value: unknown): value is { readonly digest: string; readonly id: string } => {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r["digest"] === "string" && typeof r["id"] === "string";
};

/**
 * The elements that may be inserted from node `id` (insertions.ts), on the
 * file as it is now: after it (the prefix menu), or on every side (the
 * page's block palette).
 */
export const legalInsertions = async (root: string, file: string, digest: string, id: string, allSides = false): Promise<readonly Insertion[] | "stale"> => {
  const { source, digest: now, root: tree } = await parse(root, file);
  if (now !== digest) return "stale";
  return insertionsAt(FOREST_SCHEMA, tree, source, id, allSides ? SIDES : ["after"]);
};

export interface InsertRequest {
  readonly digest: string;
  /** The node the prefix was typed in. */
  readonly id: string;
  readonly name: string;
  /** Which side of the node; after it when not given. */
  readonly side?: Side;
}

export const isInsertRequest = (value: unknown): value is InsertRequest => {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r["digest"] === "string" && typeof r["id"] === "string" && typeof r["name"] === "string" && (r["side"] === undefined || isSide(r["side"]));
};

/** An insertion as a byte splice, with the id of the element to open for typing after it lands. */
export const planInsert = async (root: string, file: string, request: InsertRequest): Promise<{ readonly plan: MovePlan; readonly focus: string | null }> => {
  const { source, digest, root: tree } = await parse(root, file);
  if (digest !== request.digest) return { plan: { kind: "stale" }, focus: null };
  const { result, focus } = planInsertion(FOREST_SCHEMA, tree, source, request.id, request.name, request.side ?? "after");
  return { plan: toPlan(source, result), focus };
};

/** A byte splice as the writer takes it, from the file at `digest`. */
export interface SpliceRequest {
  readonly digest: string;
  readonly start: number;
  readonly end: number;
  readonly expected: string;
  readonly replacement: string;
}

export const isSpliceRequest = (value: unknown): value is SpliceRequest => {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r["digest"] === "string" && typeof r["expected"] === "string" && typeof r["replacement"] === "string"
    && Number.isSafeInteger(r["start"]) && Number.isSafeInteger(r["end"]) && (r["start"] as number) >= 0 && (r["end"] as number) >= (r["start"] as number);
};

/** The splice that takes the file `plan` writes back to the file before it, in bytes. */
const inverseOf = (plan: MovePlan & { readonly kind: "write" }): Omit<SpliceRequest, "digest"> => ({
  start: plan.start,
  end: plan.start + Buffer.byteLength(plan.replacement, "utf8"),
  expected: plan.replacement,
  replacement: plan.expected,
});

/**
 * Delete node `id` (with one separator next to it), and the splice that puts
 * it back: undo is that splice, sent against the file the delete wrote.
 */
export const planRemove = async (root: string, file: string, request: { readonly digest: string; readonly id: string }): Promise<{ readonly plan: MovePlan; readonly undo: Omit<SpliceRequest, "digest"> | null }> => {
  const { source, digest, root: tree } = await parse(root, file);
  if (digest !== request.digest) return { plan: { kind: "stale" }, undo: null };
  const plan = toPlan(source, remove(FOREST_SCHEMA, tree, source, request.id));
  return { plan, undo: plan.kind === "write" ? inverseOf(plan) : null };
};

/**
 * A splice the page holds (an undo), checked against the file it was made
 * for: refused as stale when anything wrote to the file since, so it never
 * lands on bytes it was not computed from.
 */
export const planSplice = async (root: string, file: string, request: SpliceRequest): Promise<MovePlan> => {
  const bytes = await readFile(`${root}/${file}`);
  if (createHash("sha256").update(bytes).digest("hex") !== request.digest) return { kind: "stale" };
  if (request.end > bytes.length) return { kind: "refused", reason: "the splice is outside the file" };
  if (bytes.subarray(request.start, request.end).toString("utf8") !== request.expected) return { kind: "refused", reason: "the file does not read what the splice expects" };
  return { kind: "write", start: request.start, end: request.end, expected: request.expected, replacement: request.replacement };
};

/** A section's title and taxon as written (null where it has none), with the digest of the file read. */
export const readFrontmatter = async (root: string, file: string, id: string, expected?: string): Promise<{ readonly digest: string; readonly fields: Readonly<Record<Field, string | null>> } | "stale" | null> => {
  const { source, digest, root: tree } = await parse(root, file);
  // A subtree's id is a path in the file the page was built from: in another version it may name another section.
  if (expected !== undefined && expected !== digest) return "stale";
  const title = readField(tree, source, id, "title");
  const taxon = readField(tree, source, id, "taxon");
  if (title === undefined || taxon === undefined) return null;
  return { digest, fields: { title: title?.value ?? null, taxon: taxon?.value ?? null } };
};

export interface FieldRequest {
  readonly digest: string;
  /** The section: "r" for the file's own, else an inline subtree's node id. */
  readonly id: string;
  readonly field: Field;
  readonly value: string;
}

export const isFieldRequest = (value: unknown): value is FieldRequest => {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r["digest"] === "string" && typeof r["id"] === "string" && isField(r["field"]) && typeof r["value"] === "string" && r["value"].length <= 2000;
};

/**
 * Set a section's title or taxon. Written only when forester parses the
 * result and reads the field back as set: a value the checks in
 * frontmatter-edit.ts let through but forester does not take is refused here.
 */
export const planField = async (root: string, file: string, request: FieldRequest): Promise<MovePlan> => {
  const { source, digest, root: tree } = await parse(root, file);
  if (digest !== request.digest) return { kind: "stale" };
  const result = setField(FOREST_SCHEMA, tree, source, request.id, request.field, request.value);
  if (!result.ok || result.splices.length === 0) return toPlan(source, result);
  const after = await parseText(root, result.source);
  if (after === null) return { kind: "refused", reason: `forester cannot parse the tree with this ${request.field}` };
  const read = readField(after, result.source, request.id, request.field);
  if ((read?.value ?? "") !== normalise(request.value)) return { kind: "refused", reason: `the ${request.field} would not read back as written` };
  return toPlan(source, result);
};
