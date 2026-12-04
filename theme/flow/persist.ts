/**
 * What the board keeps across a reload: which trees are on it, where and how
 * big, how they are wired, and where the view is. It lives in localStorage
 * under one key per board page, not in the URL: node sizes and positions for a
 * dozen trees would make a long address nobody can share meaningfully (the
 * receiver's forest may not hold the same trees), and the board is a personal
 * workspace, like the edge-drop delay stored beside it.
 *
 * Everything read back is checked field by field. A node or edge that does not
 * parse is dropped on its own; a value that is not a saved board at all reads
 * as no board. Old or hand-edited data never throws.
 */
import type { XYPosition } from "@xyflow/svelte";

export const SIDE_IDS = ["top", "right", "bottom", "left"] as const;
export type SideId = (typeof SIDE_IDS)[number];

export interface SavedNode extends XYPosition {
  uri: string;
  width: number;
  height: number;
}

export interface SavedEdge {
  source: string;
  target: string;
  sourceHandle: SideId;
  targetHandle: SideId;
}

export interface SavedViewport extends XYPosition {
  zoom: number;
}

export interface SavedBoard {
  nodes: SavedNode[];
  edges: SavedEdge[];
  viewport: SavedViewport | null;
}

const VERSION = 1;
/** The same bounds the board's SvelteFlow uses for zoom (minZoom there, xyflow's default maximum). */
const ZOOM = { min: 0.1, max: 2 } as const;
const MIN_SIZE = 1;

/** The storage key of the board at `pathname` (`/notes/flow/`). */
export const storageKey = (pathname: string): string => `forester-flow-board:${pathname}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const isSide = (value: unknown): value is SideId => (SIDE_IDS as readonly unknown[]).includes(value);

const parseNode = (raw: unknown): SavedNode | null => {
  if (!isRecord(raw)) return null;
  const { uri, x, y, width, height } = raw;
  if (typeof uri !== "string" || uri === "") return null;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
  if (!isFiniteNumber(width) || !isFiniteNumber(height) || width < MIN_SIZE || height < MIN_SIZE) return null;
  return { uri, x, y, width, height };
};

const parseEdge = (raw: unknown): SavedEdge | null => {
  if (!isRecord(raw)) return null;
  const { source, target, sourceHandle, targetHandle } = raw;
  if (typeof source !== "string" || typeof target !== "string" || source === target) return null;
  if (!isSide(sourceHandle) || !isSide(targetHandle)) return null;
  return { source, target, sourceHandle, targetHandle };
};

const parseViewport = (raw: unknown): SavedViewport | null => {
  if (!isRecord(raw)) return null;
  const { x, y, zoom } = raw;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(zoom)) return null;
  if (zoom < ZOOM.min || zoom > ZOOM.max) return null;
  return { x, y, zoom };
};

const parseList = <T>(raw: unknown, parseOne: (item: unknown) => T | null): T[] =>
  Array.isArray(raw) ? raw.map(parseOne).filter((item): item is T => item !== null) : [];

/** A saved board from parsed JSON, or null if `raw` is not one. */
export const parseBoard = (raw: unknown): SavedBoard | null => {
  if (!isRecord(raw) || raw["version"] !== VERSION) return null;
  const seen = new Set<string>();
  const nodes = parseList(raw["nodes"], parseNode).filter((n) => !seen.has(n.uri) && seen.add(n.uri));
  const edgeKeys = new Set<string>();
  const edges = parseList(raw["edges"], parseEdge).filter((e) => {
    const key = `${e.source}\n${e.target}`;
    return !edgeKeys.has(key) && edgeKeys.add(key);
  });
  return { nodes, edges, viewport: parseViewport(raw["viewport"]) };
};

/** The board saved under `key`; null when none is saved, it does not parse, or storage is unavailable. */
export const loadBoard = (key: string): SavedBoard | null => {
  try {
    const text = localStorage.getItem(key);
    return text === null ? null : parseBoard(JSON.parse(text));
  } catch {
    return null;
  }
};

export const saveBoard = (key: string, board: SavedBoard): void => {
  try {
    localStorage.setItem(key, JSON.stringify({ version: VERSION, ...board }));
  } catch {
    // Storage full or blocked: the board still works, it just is not kept.
  }
};
