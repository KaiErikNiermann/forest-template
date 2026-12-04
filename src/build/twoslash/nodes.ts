/**
 * Shaping what a backend reports into nodes the renderer can place: the filter every
 * backend's output goes through, and the scaffold's offset arithmetic.
 *
 * Ported from the web-types demo's adapters.ts (cleanSpans), where one renderer draws
 * TypeScript, Rust and Python hovers.
 */

import { resolveNodePositions, type NodeHover, type NodeWithoutPosition, type TwoslashNode } from "twoslash-protocol";
import type { BackendResult, Scaffolded } from "./backend";

type HoverNoPos = Omit<NodeHover, "line" | "character">;

/** The first paragraph of a doc comment: popups stay short. */
export const firstParagraph = (docs: string): string | undefined => {
  const para = docs.trim().split(/\n\s*\n/u)[0]?.trim();
  return para === undefined || para === "" ? undefined : para;
};

/**
 * Drop the hovers a backend emits that do not belong on one token: empty or blank spans,
 * multi-line spans (rust-analyzer reports one covering the whole file for the crate
 * root), and spans nested inside an earlier one (a name placed inside a longer
 * identifier). Other node types pass through, as they are placed by the backend.
 */
export const cleanSpans = (code: string, nodes: readonly HoverNoPos[]): TwoslashNode[] => {
  const sorted = [...nodes].sort((a, b) => a.start - b.start || b.length - a.length);
  const kept: HoverNoPos[] = [];
  let coveredUntil = -1;
  for (const node of sorted) {
    const slice = code.slice(node.start, node.start + node.length);
    if (node.length <= 0 || slice.includes("\n") || slice.trim() === "") continue;
    if (node.start < coveredUntil) continue;
    kept.push({ ...node, target: slice });
    coveredUntil = node.start + node.length;
  }
  return resolveNodePositions(kept, code);
};

const isHover = (node: TwoslashNode): node is NodeHover => node.type === "hover";

/**
 * Keep the nodes inside `visible` and express them in the author's own text.
 * The renderer shows `code`, which is what was written, never the wrapper.
 */
export const unscaffold = (scaffolded: Scaffolded, code: string, result: BackendResult): BackendResult => {
  const [from, to] = scaffolded.visible;
  const inside = (start: number, length: number): boolean => start >= from && start + length <= to;
  const moved = result.nodes
    .filter((node) => inside(node.start, node.length))
    .map((node): NodeWithoutPosition => ({ ...node, start: node.start - from }));
  return { ...result, code, nodes: resolveNodePositions(moved, code) };
};

/** Only the hovers of `nodes`, for the log line that says how many names got a type. */
export const hoverCount = (nodes: readonly TwoslashNode[]): number => nodes.filter(isHover).length;
