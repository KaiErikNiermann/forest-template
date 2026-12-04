/**
 * What the board shares with its tree nodes: the forest's tree list and the one
 * way to put a tree on the board. Board.svelte sets it as Svelte context;
 * TreeNode.svelte reads it to open the trees its page links to.
 */
import { getContext, setContext } from "svelte";
import type { INinjaAction } from "@appulsauce/ninja-keys";
import type { Node, Position } from "@xyflow/svelte";
import { entryLabel, isTopTree, type ForestEntry } from "../dev/javascript-source/forest-entry";

export interface TreeNodeData extends Record<string, unknown> {
  uri: string;
  label: string;
  route: string;
}

export type TreeFlowNode = Node<TreeNodeData, "tree">;

/** The loose end of an edge dropped on empty canvas (AnchorNode.svelte). */
export type AnchorFlowNode = Node<{ side: Position }, "anchor">;

export type BoardNode = TreeFlowNode | AnchorFlowNode;

/** The forest's trees as palette actions, top trees first; choosing one calls `pick`. */
export const treeActions = (entries: readonly ForestEntry[], pick: (uri: string) => void): INinjaAction[] => {
  const action = (entry: ForestEntry, section: string): INinjaAction => ({
    id: entry.uri,
    title: entryLabel(entry),
    section,
    handler: () => {
      pick(entry.uri);
    },
  });
  return [
    ...entries.filter(isTopTree).map((e) => action(e, "Top trees")),
    ...entries.filter((e) => !isTopTree(e)).map((e) => action(e, "All trees")),
  ];
};

export interface BoardApi {
  /** Add the tree's node, or bring it into view if it is on the board already;
   *  with `from`, also draw an edge from that node to it. */
  openTree: (uri: string, from?: string) => void;
  /** The tree a same-origin path is the page of, if any (`/notes/00N3/` → `00N3`). */
  treeAt: (pathname: string) => ForestEntry | undefined;
  /** Mark the board as moving (a pan, drag or resize is under way), so the
   *  nodes' iframes stop taking the pointer until it ends. */
  setMoving: (moving: boolean) => void;
  /** Make the tree's node the selected one, as a click on its title bar does. */
  selectTree: (uri: string) => void;
}

const KEY = Symbol("flow-board");

export const setBoard = (api: BoardApi): void => {
  setContext(KEY, api);
};

export const getBoard = (): BoardApi => {
  const api = getContext<BoardApi | undefined>(KEY);
  if (!api) throw new Error("flow board: TreeNode rendered outside Board");
  return api;
};
