/**
 * Switch to another view of the same place by key (TASK-1.31.3; the view
 * keys are in ../hotkeys.ts, the addresses in ../view-switch.ts). Runs on the
 * dev server's injected pages: a tree's document, the flow board and the graph
 * (the AST view has its own page and handles the same keys itself).
 *
 * On a document the place is the block the block keys act on (the hovered
 * one, else the one in the middle of the viewport) and its tree. The address
 * of the page gets `#at=<bytes>` before it is left, so the browser's back
 * button lands on the same block, which is scrolled to and focused on load.
 * On the board the place is the selected tree's card, on the graph the tree
 * named by `?focus=`; those two views hold whole trees.
 */
import { decodedOrNull } from "../../build/decode";
import { parseSourceSpan } from "../../build/source-span";
import { splitKeyOf } from "../split/keys";
import { lastSecondView, rangeOfHash, splitUrl, treeOfFile, viewKeyOf, viewOfPath, viewUrl, type ByteRange, type Place, type ViewKind } from "../view-switch";
import { blockAt, blockInView, focusBlock, pageBehindFile, typing } from "./blocks";


const site = (): string => (window as Window & { __devSite?: string }).__devSite ?? "notes";

/** The tree a document page shows, from its address (`/<site>/<tree>/`). */
export const pageTree = (): string => {
  const raw = location.pathname.slice(site().length + 2).replace(/\/$/, "");
  return decodedOrNull(raw) ?? raw;
};

const BOARD_CARD_PREFIX = "tree-";

/** The tree card selected on the board, else the one the address asked for. */
const boardTree = (): string | null => {
  const card = document.querySelector<HTMLElement>(`.svelte-flow__node.selected[data-id^="${BOARD_CARD_PREFIX}"]`)?.dataset["id"];
  return card?.slice(BOARD_CARD_PREFIX.length) ?? new URLSearchParams(location.search).get("tree");
};

/** The place on the page now, or null when the page names none. */
const placeNow = async (here: ViewKind): Promise<Place | null> => {
  switch (here) {
    case "document": {
      const block = pageBehindFile() ? null : await blockInView();
      return { tree: (block === null ? null : treeOfFile(block.file)) ?? pageTree(), at: block?.node.bytes ?? null };
    }
    case "board": {
      const tree = boardTree();
      return tree === null ? null : { tree, at: null };
    }
    case "graph": {
      const tree = new URLSearchParams(location.search).get("focus");
      return tree === null ? null : { tree, at: null };
    }
    case "ast": { return null;
    }
  }
};

/** The element for `range` of `tree`'s file: one with exactly that span, else the smallest that holds it. */
export const elementForRange = (tree: string, range: ByteRange): HTMLElement | null => {
  let best: { el: HTMLElement; size: number } | null = null;
  for (const el of document.querySelectorAll<HTMLElement>("article [data-src]")) {
    const span = parseSourceSpan(el.dataset["src"] ?? "");
    if (span === null || treeOfFile(span.file) !== tree || span.start > range.start || span.end < range.end) continue;
    const size = span.end - span.start;
    if (best === null || size < best.size) best = { el, size };
  }
  return best?.el ?? null;
};

/** Scroll to the block the address names (`#at=`) and put the block keys' focus on it. */
const restorePlace = async (): Promise<void> => {
  const range = rangeOfHash(location.hash);
  if (range === null) return;
  // Fonts and formulas move the layout; the block is found after they have.
  await document.fonts.ready;
  const el = elementForRange(pageTree(), range);
  if (el === null) return;
  el.scrollIntoView({ block: "center" });
  const block = await blockAt(el);
  if (block !== null) focusBlock(block);
};

/** A page inside another (a card of the board, a pane of a split, the AST view's page) hands the key to the page around it. */
const handOver = (event: KeyboardEvent): void => {
  try {
    window.parent.dispatchEvent(new KeyboardEvent("keydown", {
      key: event.key, code: event.code, altKey: event.altKey, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, bubbles: true,
    }));
  } catch { /* the page around is another origin: nothing to hand to */ }
};

/** Leave this page for `address` of the place it is at; the page's own address keeps the place first, so back returns to it. */
const leaveFor = (here: ViewKind, address: (place: Place) => string): void => {
  void placeNow(here).then((place) => {
    if (place === null) return;
    if (here === "document" && place.at !== null) history.replaceState(history.state, "", `#at=${place.at.start}-${place.at.end}`);
    location.assign(address(place));
  });
};

const onKey = (event: KeyboardEvent): void => {
  const split = splitKeyOf(event);
  const target = viewKeyOf(event);
  // The split keys act even while typing: they leave the field rather than type in it.
  if (split === null && (target === null || typing(event.target))) return;
  const embedded = window.parent !== window;
  // Only the open key means something on a page of its own; focus and close belong to the split around a pane.
  if (split !== null && split !== "open" && !embedded) return;
  event.preventDefault();
  if (embedded) { handOver(event); return; }
  const here = viewOfPath(location.pathname, site());
  if (here === null) return;
  if (split === "open") {
    // The view beside the document is the one this page is, else the one the split showed last.
    if (here === "board" || here === "graph") leaveFor(here, (place) => splitUrl(here, place, site()));
    else if (here === "document") leaveFor(here, (place) => splitUrl(lastSecondView(), place, site()));
  } else if (target !== null && here !== target) leaveFor(here, (place) => viewUrl(target, place, site()));
};

export const initSwitch = (): void => {
  document.addEventListener("keydown", onKey);
  // A key handed over by a page inside this one is dispatched on the window, which the document's listener does not see.
  // Only one dispatched on the window itself: a replayed key dispatched on an element (the command palette's) reaches
  // the document's listener first, and would act twice.
  window.addEventListener("keydown", (event) => { if (!event.isTrusted && event.target === window) onKey(event); });
  if (window.parent === window && viewOfPath(location.pathname, site()) === "document") void restorePlace();
};
