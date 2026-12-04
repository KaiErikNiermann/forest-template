/**
 * What the corpus fuzzers (corpus-moves.ts, corpus-edits.ts) share: a seeded
 * generator, forester's parse of many files at once, and a tree's shape (its
 * kinds and leaf text, whitespace collapsed) for comparing an edit's result
 * with what it should read back as.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import type { AstNode } from "./ast";
import type { SyntaxFile } from "./from-syntax";

export const ROOT = path.resolve(__dirname, "../../..");
const BATCH_SIZE = 200;
/** A batch took 133-169 ms (2026-11-28); a hung forester must fail the run, not stall it. */
const BATCH_TIMEOUT_MS = 60_000;

export type Shape = readonly [string, readonly Shape[]] | string;
export type MutableShape = [string, MutableShape[]] | string;

export const tally = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

/** The refusal text without its leading node-id word, so equal reasons group. */
export const stripId = (reason: string): string => reason.replace(/^\S+ /, "");

/**
 * Seeded LCG: the same seed gives the same sample on every run. The draw comes
 * from the state's high bits: with a power-of-two modulus the low bits cycle with
 * a short period (the lowest two repeat every 4 draws), so `state % 4` after
 * another draw was far from uniform and some choices were never made.
 */
export const makeRng = (seed: number): ((n: number) => number) => {
  let state = seed;
  return (n) => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return Math.floor((state / 2 ** 31) * n);
  };
};

export const parseBatches = (files: readonly string[]): SyntaxFile[] => {
  const out: SyntaxFile[] = [];
  for (let i = 0; i < files.length; i += BATCH_SIZE) {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- forester is expected on PATH, as for the build
    const stdout = execFileSync("forester", ["query", "syntax", ...files.slice(i, i + BATCH_SIZE)], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 1 << 28,
      timeout: BATCH_TIMEOUT_MS,
    });
    out.push(...(JSON.parse(stdout) as SyntaxFile[]));
  }
  return out;
};

// --- Shapes ---

/** Leaf text with whitespace collapsed: a moved block is re-indented on purpose. */
export const shapeOf = (node: AstNode, src: string): Shape =>
  node.body === null
    ? `${node.kind}:${src.slice(node.range.start, node.range.end).replaceAll(/\s+/g, " ")}`
    : [node.kind, node.children.map((c) => shapeOf(c, src))];

export const parentId = (id: string): string => id.slice(0, id.lastIndexOf("."));
export const lastIndex = (id: string): number => Number(id.slice(id.lastIndexOf(".") + 1));

export const shapeAt = (shape: MutableShape, id: string): [string, MutableShape[]] =>
  id
    .split(".")
    .slice(1)
    .reduce<MutableShape>((s, i) => (s as [string, MutableShape[]])[1][Number(i)]!, shape) as [string, MutableShape[]];

export const isText = (s: MutableShape): s is string => typeof s === "string" && s.startsWith("#text:");

/** Two text runs left side by side read back as one. */
// eslint-disable-next-line sonarjs/function-return-type -- a shape is a leaf string or a [kind, children] pair by design
export const mergeText = (shape: MutableShape): MutableShape => {
  if (typeof shape === "string") return shape;
  const merged: MutableShape[] = [];
  for (const child of shape[1].map(mergeText)) {
    const last = merged.at(-1);
    if (last !== undefined && isText(child) && isText(last)) merged[merged.length - 1] = `${last} ${child.slice(6)}`;
    else merged.push(child);
  }
  return [shape[0], merged];
};

