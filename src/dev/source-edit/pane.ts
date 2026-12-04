/**
 * A page that is one pane of the split view (TASK-1.31.4; its window's name
 * says so, src/dev/split/protocol.ts): it tells the shell around
 * it what is selected in it, and shows what the shell tells it is selected in
 * the other pane. Runs on the dev server's injected pages; on any other page
 * it does nothing.
 *
 *  - the document (`?pane=document`): a click in the page, or the block the
 *    block keys focus, selects the span's place; a place shown to it is
 *    scrolled to and marked, as the AST view marks the node's element.
 *  - the board and the graph (`?pane=second`): the theme tells of a tree
 *    chosen there with a window event, which becomes a selection (the graph's
 *    click on a node then stays in the split instead of leaving it). A tree
 *    shown to the board is put on it, as `?tree=` does.
 */
import { parseSourceSpan } from "../../build/source-span";
import { mark } from "../split/page-sync";
import { paneMessageOf, paneRoleOf, sendPaneMessage } from "../split/protocol";
import { treeOfFile, viewOfPath, type Place } from "../view-switch";
import { blockInView } from "./blocks";
import { elementForRange, pageTree } from "./switch";

/** The board's own window events for a tree opened or chosen on it (theme/flow/Board.svelte), and the graph's for a node clicked. */
const BOARD_OPEN_TREE = "forester:open-tree";
const BOARD_SELECT = "forester:board-select";
const GRAPH_NODE_CLICK = "forester:graph-node-click";

const tell = (place: Place): void => {
  sendPaneMessage(window.parent, { kind: "select", place });
};

/** The place of the smallest span around `target` on the document, or null outside the article. */
const placeAround = (target: EventTarget | null): Place | null => {
  const el = target instanceof Element ? target.closest<HTMLElement>("article [data-src]") : null;
  const span = parseSourceSpan(el?.dataset["src"] ?? "");
  const tree = span === null ? null : treeOfFile(span.file);
  return span === null || tree === null ? null : { tree, at: { start: span.start, end: span.end } };
};

const initDocument = (): void => {
  document.addEventListener("click", (event) => {
    const place = placeAround(event.target);
    if (place !== null) tell(place);
  }, true);
  // Alt+M and the jump keys put the focus on the block's handle: that block is the selected one.
  document.addEventListener("focusin", (event) => {
    if (!(event.target instanceof Element) || !event.target.classList.contains("dev-block-handle")) return;
    void blockInView().then((block) => {
      const tree = block === null ? null : treeOfFile(block.file);
      if (block !== null && tree !== null) tell({ tree, at: block.node.bytes });
    });
  });
  window.addEventListener("message", (event) => {
    const message = paneMessageOf(event.data);
    if (event.origin !== window.location.origin || message?.kind !== "show" || event.source !== window.parent || message.place.tree !== pageTree()) return;
    const el = message.place.at === null ? null : elementForRange(message.place.tree, message.place.at);
    mark(document, el);
  });
  // The shell learns which tree the page is on whenever one loads, also after a link followed inside the pane.
  tell({ tree: pageTree(), at: null });
};

const initOther = (): void => {
  document.documentElement.dataset["pane"] = "second";
  window.addEventListener(BOARD_SELECT, (event) => {
    const tree = (event as CustomEvent<{ tree: string }>).detail.tree;
    tell({ tree, at: null });
  });
  // A click on a graph node chooses its tree; inside a split the document opens it, so the graph stays.
  window.addEventListener(GRAPH_NODE_CLICK, (event) => {
    event.preventDefault();
    tell({ tree: (event as CustomEvent<{ tree: string }>).detail.tree, at: null });
  });
  window.addEventListener("message", (event) => {
    const message = paneMessageOf(event.data);
    if (event.origin !== window.location.origin || message?.kind !== "show" || event.source !== window.parent) return;
    window.dispatchEvent(new CustomEvent(BOARD_OPEN_TREE, { detail: { tree: message.place.tree } }));
  });
  if (viewOfPath(location.pathname, (window as Window & { __devSite?: string }).__devSite ?? "notes") === "graph") reloadWhenBuildEnds();
  sendPaneMessage(window.parent, { kind: "ready" });
};

const GRAPH_EPOCH_KEY = "forester-split-graph-epoch";

/**
 * The graph reads its data once, when it loads, and a rebuild reloads the page
 * when its pages are published, which is before the graph's data is written.
 * So a build that ended after this page began may have left it with the old
 * data, and the page loads again, once for each build (the end of the last
 * one is kept in sessionStorage, so a clock that runs behind the server's
 * cannot make it reload without end).
 */
const reloadWhenBuildEnds = (): void => {
  const reloadFor = (epoch: number): void => {
    if (epoch <= performance.timeOrigin) return;
    try {
      if (epoch <= Number(sessionStorage.getItem(GRAPH_EPOCH_KEY) ?? 0)) return;
      sessionStorage.setItem(GRAPH_EPOCH_KEY, String(epoch));
    } catch { return; }
    location.reload();
  };
  window.addEventListener("forester:build", (event) => {
    const message = (event as CustomEvent<{ type?: string; epoch?: number }>).detail;
    if (message.type === "build_done" && typeof message.epoch === "number") reloadFor(message.epoch);
  });
  // A build that ended before the dev editors loaded was not heard of.
  void fetch("/__dev/build-status").then(async (response) => {
    const status = await response.json() as { building?: boolean; lastBuildEpoch?: number };
    if (status.building !== true && typeof status.lastBuildEpoch === "number") reloadFor(status.lastBuildEpoch);
  });
};

export const initPane = (): void => {
  const pane = window.parent === window ? null : paneRoleOf(window.name);
  if (pane === "document") initDocument();
  else if (pane === "second") initOther();
};
