/*
 * Moving blocks and list items on the page (TASK-1.5), through the AST editor.
 *
 * Hovering a block marks it with a light band across the column (region.ts;
 * only that block, not the sections around it, and only while the pointer is
 * on it or on its handle) and shows a handle in its margin. The block is the deepest
 * element whose `data-src` span is exactly a movable node of the editor's tree
 * for that file (scripts/build/prose/, served as /__dev/ast.json). Dragging
 * the handle asks the server where that node may go (/__dev/ast-targets, the
 * editor's own verdict), shows a line at the nearest of those places only,
 * and a drop moves the block on the page at once; the write follows in the
 * background (pending.ts, TASK-1.9), and the rebuild's reload waits for it.
 *
 * Keyboard (the keys are configurable, ../hotkeys.ts; defaults here): Alt+M
 * puts focus on the handle of the block nearest the middle of the viewport;
 * on a focused handle the arrow keys step through the allowed places, Enter
 * moves there and Escape cancels. Alt+N and Alt+Shift+N add a block below or
 * above the hovered block (or the one in view).
 *
 * In the handle's column, centred on the space under the block (where the
 * block would go), a muted + asks for a new block after this one (TASK-1.16; the palette is insert.ts): the handle and the + only send
 * ADD_EVENT and DELETE_EVENT, with the block, and insert.ts does the rest.
 * On a focused handle, / opens the palette and Delete deletes the block.
 *
 * Touch never drags (lift.ts): a hold on a block, or a tap on its handle,
 * lifts it, and buttons or swipes step it up and down.
 */

import type { ViewFile, ViewNode } from "../../build/prose/view";
import { addStyles, errorBox, onContentSwapped, registerBusy, spanOf } from "./core";
import { glyph } from "../icons";
import { bindings, pressed } from "../hotkeys";
import { anchorNow, anchorOf, indexOf, othersIn, sameAnchor, type LocalTree } from "./local-tree";
import { flipsDone, settleFlips } from "./flip";
import { flush, placesFor, prepareMove, settled, stageMove } from "./pending";
import { showRegion, type Region } from "./region";
import { distinguish, nearestSlot, type Slot, type Target } from "./slots";
import { elementOf, headers, nodeAt, viewOf } from "./views";


export interface Block {
  readonly el: HTMLElement;
  readonly file: string;
  readonly view: ViewFile;
  readonly node: ViewNode;
}

/** The deepest block at or above `start` that the editor may move. */
export const blockAt = async (start: Element | null): Promise<Block | null> => {
  for (let el = start?.closest<HTMLElement>("[data-src]"); el; el = el.parentElement?.closest<HTMLElement>("[data-src]")) {
    const span = spanOf(el);
    if (span === null) continue;
    const view = await viewOf(span.file);
    const node = view === null ? undefined : nodeAt(view, span.start, span.end);
    if (view !== null && node?.movable === true && node.role !== "inline") return { el, file: span.file, view, node };
  }
  return null;
};

// ---- where a block may land, as lines on the page

/**
 * The line for `target` (an index into `base`, the file's last view from the
 * server), drawn against where the page shows things now: `tree` is the base
 * as pending moves rearranged it (pending.ts), and a place is the sibling it
 * goes before, wherever that sibling now is.
 */
const slotFor = (file: string, base: ViewFile, tree: LocalTree, nodeId: string, target: Target): Slot | null => {
  const anchor = anchorOf(base, nodeId, target);
  if (anchor === null) return null;
  const others = othersIn(tree, anchor.containerId, nodeId);
  const before = anchor.beforeId === null ? undefined : others.find((o) => o.base.id === anchor.beforeId);
  const after = anchor.beforeId === null ? others.at(-1) : undefined;
  const container = tree.byId.get(anchor.containerId);
  const near = before ?? after;
  const el = near === undefined ? (container === undefined ? null : elementOf(file, container.base)) : elementOf(file, near.base);
  if (el === null) return null;
  const rect = el.getBoundingClientRect();
  const top = (before !== undefined || near === undefined ? rect.top : rect.bottom) + window.scrollY;
  return { target, top, left: rect.left + window.scrollX, width: rect.width };
};

/**
 * The places `block` may go, as lines, or why there are none. A pending move
 * of another block in the file is written first; `block` comes back as it is
 * after that (its node id may have changed). Never throws and never waits
 * forever: a drag in progress holds the page's live reload, so a failure here
 * must end the drag, not strand it.
 */
export const fetchSlots = async (block: Block): Promise<{ readonly block: Block; readonly slots: Slot[]; readonly home: Target | null } | string> => {
  const ready = await prepareMove(block.file, block.node.id);
  // The places are drawn from the layout, not from a frame of a slide still running.
  await flipsDone();
  if (typeof ready === "string") return ready;
  const fresh = await blockAt(block.el);
  if (fresh === null) return "this block is no longer in the file's tree";
  const places = await placesFor(fresh.file, fresh.node.id);
  if (typeof places === "string") return places;
  const { base, tree } = ready;
  const here = anchorNow(tree, fresh.node.id);
  const slots = distinguish(places
    .filter((t) => !sameAnchor(anchorOf(base, fresh.node.id, t), here))
    .map((t) => slotFor(fresh.file, base, tree, fresh.node.id, t))
    .filter((s): s is Slot => s !== null))
    .sort((a, b) => a.top - b.top || a.left - b.left);
  return { block: fresh, slots, home: here === null ? null : indexOf(base, here) };
};

// ---- the handle, the line and the move

const GRIP = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="currentColor">${
  [9, 15].flatMap((x) => [5, 12, 19].map((y) => `<circle cx="${x}" cy="${y}" r="1.6"/>`)).join("")}</svg>`;
const SPINNER = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-6.22-8.56"/></svg>`;

const handle = document.createElement("button");
handle.type = "button";
handle.className = "dev-block-handle";
handle.setAttribute("aria-label", "Move block");
handle.title = "Drag to move. From the keyboard: arrows choose a place, Enter moves, Escape cancels.";
handle.innerHTML = GRIP;
const line = document.createElement("div");
line.className = "dev-block-line";
line.hidden = true;
/** Where a new block would go: grey and translucent, quieter than a move's line. */
const insertLine = document.createElement("div");
insertLine.className = "dev-block-insert-line";
insertLine.hidden = true;

/**
 * Draw the insert line between `el` and what follows it (halfway across the
 * space between them, when they are close), or hide it for null.
 */
/** Where a block after `el` would go (viewport y): halfway across the space below it when that is small, else just under it. */
const insertY = (el: HTMLElement): number => {
  const rect = el.getBoundingClientRect();
  const next = el.nextElementSibling?.getBoundingClientRect();
  const gap = next === undefined ? 0 : next.top - rect.bottom;
  return rect.bottom + (gap > 0 && gap < 48 ? gap / 2 : 3);
};

export const showInsertLine = (el: HTMLElement | null, edge: "below" | "above" = "below"): void => {
  insertLine.hidden = el === null;
  if (el === null) return;
  const rect = el.getBoundingClientRect();
  const y = edge === "below" ? insertY(el) : rect.top - 3;
  insertLine.style.insetBlockStart = `${y - 1 + window.scrollY}px`;
  insertLine.style.insetInlineStart = `${rect.left + window.scrollX}px`;
  insertLine.style.inlineSize = `${rect.width}px`;
};

/** The handle's width (24 px) and the space between it and the block. */
const HANDLE_GAP = 28;
/** The least space between the handle and the + under it. */
const PLUS_SPACE = 4;

const plus = document.createElement("button");
plus.type = "button";
plus.className = "dev-block-plus";
plus.setAttribute("aria-label", "Add a block after this one");
plus.title = "Add a block after this one";
plus.innerHTML = glyph("plus", 16);

/** Asks for a block after `detail.block`, the palette opening under `detail.at` (document coordinates). */
export const ADD_EVENT = "dev-block-add";
/** Asks for `detail.block` to be deleted. */
export const DELETE_EVENT = "dev-block-delete";
export interface BlockRequest {
  readonly block: Block;
  readonly at: { readonly top: number; readonly left: number };
  /** Asked by touch: the palette does not focus its field, which would cover the list with the keyboard. */
  readonly touch: boolean;
  /** Where the palette starts: above the block or below it. */
  readonly side: "before" | "after";
}

/** Sent on document with the block when a touch on its handle asks for it to be lifted (lift.ts listens). */
export const LIFT_EVENT = "dev-block-lift";

let hovered: Block | null = null;
/**
 * A drag: the places it may go, the one chosen, and how the page shows it.
 * The page shows the block at the chosen place (a held staged move, so the
 * blocks it displaces shift and a list numbers itself afresh); where it cannot
 * before the rebuild (an empty container), the block stays home and a line
 * marks the place. `shown` is what the page shows now; previews run one at a
 * time (`busy`), each going to the latest choice.
 */
interface Drag {
  block: Block;
  slots: Slot[];
  chosen: Slot | undefined;
  home: Target | null;
  shown: { readonly slot: Slot | undefined; readonly preview: boolean };
  busy: Promise<void> | null;
  /** Whether the places arrived (startDrag); a key pressed before then waits on it. */
  ready: Promise<boolean>;
}

let dragging: Drag | null = null;
let waitingForReload = false;

/** The band on the hovered block. */
let band: { readonly el: HTMLElement; readonly region: Region } | null = null;

const markHovered = (el: HTMLElement | null): void => {
  if ((band?.el ?? null) === el) return;
  band?.region.remove();
  band = el === null ? null : { el, region: showRegion(el, "hover") };
};

const showHandle = (block: Block | null): void => {
  hovered = block;
  markHovered(block === null || waitingForReload ? null : block.el);
  plus.hidden = true;
  if (!paletteOpen()) showInsertLine(null);
  if (block === null || waitingForReload) { handle.hidden = true; return; }
  const rect = block.el.getBoundingClientRect();
  // A list item's marker sits in its list's padding, left of the item: the
  // handle goes left of the list, so it never covers the number or bullet.
  const list = block.el.tagName === "LI" ? block.el.parentElement : null;
  const left = Math.min(rect.left, list?.getBoundingClientRect().left ?? rect.left);
  // The handle never covers the block's text: in the left margin when it fits,
  // else in the right one; on a screen with room in neither (a phone), no
  // handle on hover, and the keyboard (Alt+M) still moves blocks.
  let x: number | null = null;
  if (left >= HANDLE_GAP) x = left - HANDLE_GAP;
  else if (rect.right + HANDLE_GAP <= document.documentElement.clientWidth) x = rect.right + HANDLE_GAP - 24;
  if (x === null) { handle.hidden = true; return; }
  handle.hidden = false;
  handle.style.insetBlockStart = `${rect.top + window.scrollY}px`;
  handle.style.insetInlineStart = `${x + window.scrollX}px`;
  // The + in the same column, on the line where a new block would go, never
  // up against the handle (a block shorter than the two keeps them apart).
  plus.hidden = false;
  plus.style.insetBlockStart = `${Math.max(insertY(block.el) - 12, rect.top + 24 + PLUS_SPACE) + window.scrollY}px`;
  plus.style.insetInlineStart = `${x + window.scrollX}px`;
};

/** The page's spans are stale until the rebuild a write caused lands: no handle until then. */
let paletteOpen = (): boolean => false;
/** insert.ts says whether its palette is open, which keeps the insert line after the pointer leaves the +. */
export const setPaletteOpen = (isOpen: () => boolean): void => { paletteOpen = isOpen; };

export const markStale = (): void => {
  waitingForReload = true;
  handle.hidden = true;
  plus.hidden = true;
  markHovered(null);
};

/** Send ADD_EVENT or DELETE_EVENT for `block`. */
export const requestFor = (name: typeof ADD_EVENT | typeof DELETE_EVENT, block: Block, touch = false, side: "before" | "after" = "after"): void => {
  const rect = block.el.getBoundingClientRect();
  document.dispatchEvent(new CustomEvent<BlockRequest>(name, { detail: { block, at: { top: rect.bottom + window.scrollY, left: rect.left + window.scrollX }, touch, side } }));
};

const showLine = (slot?: Slot): void => {
  line.hidden = slot === undefined;
  if (slot === undefined) return;
  line.style.insetBlockStart = `${slot.top - 1}px`;
  line.style.insetInlineStart = `${slot.left}px`;
  line.style.inlineSize = `${slot.width}px`;
};

const fail = (block: Block, message: string): void => {
  block.el.querySelector(":scope > .dev-source-error")?.remove();
  const box = errorBox(`Not moved: ${message}`);
  box.addEventListener("click", () => box.remove());
  block.el.append(box);
};

/**
 * The place a release would go to, for anyone watching (the browser tests):
 * as `target:index`, where it is (`top|left|width`, as a line would draw it,
 * in the page as it stood when the drag began), and whether the page shows
 * the block there.
 */
const markChosen = (slot?: Slot, preview = false): void => {
  if (slot === undefined) {
    for (const key of ["chosen", "place", "preview"]) delete handle.dataset[key];
    return;
  }
  handle.dataset["chosen"] = `${slot.target.targetId}:${slot.target.index}`;
  handle.dataset["place"] = `${slot.top}|${slot.left}|${slot.width}`;
  if (preview) handle.dataset["preview"] = "";
  else delete handle.dataset["preview"];
};

/** Show `drag`'s block at its chosen place, or home when none; the latest choice wins. */
const preview = (drag: Drag): Promise<void> => {
  drag.busy ??= (async () => {
    while (drag.shown.slot !== drag.chosen) {
      const slot = drag.chosen;
      const { file, node } = drag.block;
      const target = slot?.target ?? drag.home;
      const staged = target === null ? "no home" : await stageMove(file, node.id, target, { hold: true });
      // Where the page cannot show it, the block goes home and a line marks the place.
      if (staged !== true && drag.home !== null) await stageMove(file, node.id, drag.home, { hold: true });
      const shown = staged === true && slot !== undefined;
      drag.shown = { slot, preview: shown };
      // A drag that ended keeps no marks (endDrag cleared them).
      if (dragging !== drag) continue;
      showLine(shown ? undefined : slot);
      markChosen(slot, shown);
    }
    drag.busy = null;
  })();
  return drag.busy;
};

const choose = (drag: Drag, slot: Slot | undefined): void => {
  drag.chosen = slot;
  markChosen(slot, drag.shown.preview && drag.shown.slot === slot);
  void preview(drag);
};

/** End the drag: back home when `put` is false (Escape, a cancel), else put down where it shows. */
const endDrag = (put = false): void => {
  const drag = dragging;
  dragging = null;
  delete handle.dataset["slots"];
  handle.classList.remove("dev-block-handle--dragging");
  markChosen();
  showLine();
  if (drag === null) return;
  if (!put) drag.chosen = undefined;
  void (async () => {
    await preview(drag);
    if (drag.shown.slot === undefined) return;
    await (drag.shown.preview ? putDown(drag.block) : commit(drag.block, drag.shown.slot));
  })();
};

/** Move `block` to `target` (/__dev/ast-move): the moved node's id in the new file, or why it did not move. Never throws. */
export const requestMove = async (block: Block, target: Target): Promise<{ readonly ok: true; readonly movedId: string | null } | { readonly ok: false; readonly reason: string }> => {
  try {
    const response = await fetch(`/__dev/ast-move?file=${encodeURIComponent(block.file)}`, {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify({ digest: block.view.digest, id: block.node.id, ...target }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) {
      // The editor answers in JSON, the dev server's guard in plain text.
      let reason = text.trim();
      try { reason = (JSON.parse(text) as { reason?: string }).reason ?? reason; } catch { /* plain text */ }
      return { ok: false, reason: reason || `refused (${response.status})` };
    }
    const body = JSON.parse(text) as { movedId?: string | null };
    // The file has changed: every span on this page is stale until the rebuild reloads it.
    markStale();
    return { ok: true, movedId: body.movedId ?? null };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
};

export const failMove = (block: Block, message: string): void => fail(block, message);

/**
 * Move `block` to `target`: on the page at once, written after a quiet moment
 * (pending.ts). Where the page cannot show the place before the rebuild (an
 * empty container), the move is written now and the page reloads, as before.
 */
export const moveBlock = async (block: Block, target: Target): Promise<
  { readonly ok: true; readonly staged: true } | { readonly ok: true; readonly staged: false; readonly movedId: string | null } | { readonly ok: false; readonly reason: string }
> => {
  const staged = await stageMove(block.file, block.node.id, target);
  if (staged === true) return { ok: true, staged: true };
  await settled(block.file);
  const moved = await requestMove(block, target);
  return moved.ok ? { ok: true, staged: false, movedId: moved.movedId } : moved;
};

/** Write the move the page already shows: at once, not after a pause. */
const putDown = async (block: Block): Promise<void> => {
  handle.innerHTML = SPINNER;
  handle.classList.add("dev-block-handle--working");
  try {
    await flush(block.file);
    showHandle(hovered);
  } finally {
    handle.innerHTML = GRIP;
    handle.classList.remove("dev-block-handle--working");
  }
};

const commit = async (block: Block, slot: Slot): Promise<void> => {
  handle.innerHTML = SPINNER;
  handle.classList.add("dev-block-handle--working");
  try {
    const moved = await moveBlock(block, slot.target);
    if (!moved.ok) fail(block, moved.reason);
    else if (moved.staged) showHandle(hovered);
  } finally {
    handle.innerHTML = GRIP;
    handle.classList.remove("dev-block-handle--working");
  }
};

const startDrag = (block: Block): Promise<boolean> => {
  const drag: Drag = { block, slots: [], chosen: undefined, home: null, shown: { slot: undefined, preview: false }, busy: null, ready: Promise.resolve(false) };
  dragging = drag;
  drag.ready = loadPlaces(drag);
  return drag.ready;
};

const loadPlaces = async (drag: Drag): Promise<boolean> => {
  const { block } = drag;
  handle.classList.add("dev-block-handle--dragging");
  const found = await fetchSlots(block);
  if (dragging !== drag) return false;
  if (typeof found === "string") { endDrag(); fail(block, found); return false; }
  drag.block = found.block;
  drag.home = found.home;
  const slots = found.slots;
  drag.slots = slots;
  // How many places it may go, for anyone watching (the browser tests wait on it).
  handle.dataset["slots"] = String(slots.length);
  return true;
};

handle.addEventListener("pointerdown", (event) => {
  if (hovered === null || event.button !== 0) return;
  // Touch never drags: a tap on the handle lifts the block instead (lift.ts).
  if (event.pointerType === "touch") {
    event.preventDefault();
    document.dispatchEvent(new CustomEvent<Block>(LIFT_EVENT, { detail: hovered }));
    return;
  }
  event.preventDefault();
  handle.setPointerCapture(event.pointerId);
  void startDrag(hovered);
});

handle.addEventListener("pointermove", (event) => {
  if (dragging === null || dragging.slots.length === 0) return;
  // The places are where they were when the drag began: the preview moving
  // blocks under the pointer does not move them, so a choice never flickers.
  const slot = nearestSlot(dragging.slots, event.pageX, event.pageY);
  if (slot !== dragging.chosen) choose(dragging, slot);
});

handle.addEventListener("pointerup", () => { endDrag(true); });

handle.addEventListener("pointercancel", () => { endDrag(); });

// Keyboard: the arrows step through the allowed places, from the block's own position.
handle.addEventListener("keydown", (event) => {
  if (event.key === "Escape") { endDrag(); return; }
  if (hovered === null) return;
  if (dragging === null && (event.key === "/" || pressed(event, "delete-block"))) {
    event.preventDefault();
    requestFor(event.key === "/" ? ADD_EVENT : DELETE_EVENT, hovered);
    return;
  }
  if (event.key === "Enter" && dragging?.chosen !== undefined) {
    event.preventDefault();
    endDrag(true);
    return;
  }
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  const step = event.key === "ArrowDown" ? 1 : -1;
  const block = hovered;
  void (async () => {
    const ready = dragging?.block.el === block.el ? dragging.ready : startDrag(block);
    if (!(await ready) || dragging === null) return;
    const { slots, chosen } = dragging;
    settleFlips();
    const own = block.el.getBoundingClientRect().top + window.scrollY;
    const current = chosen === undefined ? slots.findIndex((s) => s.top > own) - (step > 0 ? 1 : 0) : slots.indexOf(chosen);
    const next = slots[Math.min(slots.length - 1, Math.max(0, current + step))];
    choose(dragging, next);
    await preview(dragging);
    (dragging?.shown.preview === true ? block.el : line).scrollIntoView({ block: "nearest" });
  })();
});

/** Escape cancels a drag wherever focus is (a pointer drag never focuses the handle). */
const onEscape = (event: KeyboardEvent): void => {
  if (event.key !== "Escape" || dragging === null) return;
  event.preventDefault();
  endDrag();
};

/** Bumped on every hover: only the latest hover's lookup may move the handle. */
let hoverTurn = 0;

/** The element the last pointer event was handled for. */
let lastTarget: EventTarget | null = null;

/**
 * On every pointer move, not only on entering an element: a pointer resting on
 * a block while the page reloads (after a move) enters nothing new, so with
 * pointerover alone its handle would not show until it left and came back.
 */
const onPointerMove = (event: PointerEvent): void => {
  // Touch has no hover: a finger passing over a block shows no handle.
  if (event.pointerType === "touch" || event.target === lastTarget) return;
  lastTarget = event.target;
  onPointerOver(event);
};

const onPointerOver = (event: PointerEvent): void => {
  if (dragging !== null) return;
  // On the handle or the +, the band shows the block they act on.
  if ([handle, plus].some((b) => b === event.target || b.contains(event.target as Node))) { markHovered(waitingForReload ? null : hovered?.el ?? null); return; }
  // A lookup can wait on a file's tree while a later one (over a title, say)
  // returns at once; without the turn, the stale one would win.
  hoverTurn += 1;
  const turn = hoverTurn;
  const { clientX: x, clientY: y } = event;
  void blockAt(event.target as Element).then((block) => {
    if (turn !== hoverTurn || dragging !== null) return;
    if (block !== null && block.el === hovered?.el) { markHovered(waitingForReload ? null : block.el); return; }
    // On the way from a block to its handle the pointer crosses the margin and
    // whatever holds the block (a list item's marker is in its list's padding,
    // a section has its own): the handle stays while the pointer is in the
    // block's gutter, unless it came onto another block that is not around it.
    const around = block === null || block.el.contains(hovered?.el ?? null);
    // The band goes as soon as the pointer is off the block; only the handle waits.
    if (hovered !== null && around && inGutter(hovered.el, x, y)) { markHovered(null); return; }
    showHandle(block);
  });
};

/** Whether (`x`, `y`) is between `el` and its handle, at the block's height: the way from one to the other. */
const inGutter = (el: HTMLElement, x: number, y: number): boolean => {
  if (handle.hidden) return false;
  const rect = el.getBoundingClientRect();
  const [a, b] = [handle.getBoundingClientRect(), plus.hidden ? handle.getBoundingClientRect() : plus.getBoundingClientRect()];
  const grip = { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
  const slack = 8;
  const beside = (x < rect.left && x >= grip.left - slack) || (x > rect.right && x <= grip.right + slack);
  return y >= Math.min(rect.top, grip.top) && y <= Math.max(rect.bottom, grip.bottom) && beside;
};

/** Whether a key pressed at `target` is typing: then the editor keys are the field's. */
const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, math-field") !== null);

/** The block a key acts on: the one with the focused handle or the pointer on it, else the one nearest the middle of the viewport. */
export const blockInView = async (): Promise<Block | null> =>
  hovered ?? await blockAt(document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2));

/** Focus a block's handle (Alt+M), or ask for a block below or above it (Alt+N, Alt+Shift+N). */
const onKey = (event: KeyboardEvent): void => {
  const keys = bindings();
  const action = (["focus-block", "add-below", "add-above"] as const).find((a) => pressed(event, a, keys));
  if (action === undefined || typing(event.target) || waitingForReload || dragging !== null) return;
  event.preventDefault();
  void blockInView().then((block) => {
    showHandle(block);
    if (block === null) return;
    if (action === "focus-block") handle.focus();
    else requestFor(ADD_EVENT, block, false, action === "add-above" ? "before" : "after");
  });
};

/** After an in-place rebuild the page is new: no block is hovered, none waits for a reload. */
const resetAfterSwap = (): void => {
  waitingForReload = false;
  lastTarget = null;
  hoverTurn += 1;
  showHandle(null);
};

export const initBlockMover = (): void => {
  onContentSwapped(resetAfterSwap);
  addStyles(`
.dev-block-handle {
  position: absolute; z-index: var(--z-controls, 20);
  display: grid; place-items: center; inline-size: 24px; block-size: 24px; padding: 0;
  /* A flat grey surface of its own, so over the hover band it reads as a control, not as part of the block. */
  color: var(--muted-color, #6b6b76); border: 0; border-radius: var(--radius-sm, 3px);
  background: color-mix(in srgb, var(--text-color, #1b1b21) 10%, var(--bg-color, #fff));
  cursor: grab; touch-action: none;
}
/* The display above would override the hidden attribute's display: none. */
.dev-block-handle[hidden], .dev-block-line[hidden], .dev-block-plus[hidden], .dev-block-insert-line[hidden] { display: none; }
.dev-block-insert-line {
  position: absolute; z-index: var(--z-controls, 20); block-size: 2px; pointer-events: none;
  background: color-mix(in srgb, var(--text-color, #1b1b21) 28%, transparent); border-radius: 1px;
}
/* Quieter than the handle: no surface of its own until the pointer is on it. */
.dev-block-plus {
  position: absolute; z-index: var(--z-controls, 20);
  display: grid; place-items: center; inline-size: 24px; block-size: 24px; padding: 0;
  color: var(--muted-color, #6b6b76); opacity: 0.7; border: 0; border-radius: var(--radius-sm, 3px);
  background: transparent; cursor: pointer;
}
.dev-block-plus:hover, .dev-block-plus:focus-visible { opacity: 1; color: var(--text-color, #1b1b21); background: color-mix(in srgb, var(--text-color, #1b1b21) 10%, var(--bg-color, #fff)); }
.dev-block-handle:hover, .dev-block-handle:focus-visible { background: color-mix(in srgb, var(--text-color, #1b1b21) 18%, var(--bg-color, #fff)); color: var(--text-color, #1b1b21); }
.dev-block-handle--dragging { cursor: grabbing; }
.dev-block-handle--working svg { animation: dev-block-spin 0.9s linear infinite; }
@media (prefers-reduced-motion: reduce) { .dev-block-handle--working svg { animation-duration: 3s; } }
@keyframes dev-block-spin { to { rotate: 1turn; } }
/* The theme tints every section under the pointer, nested ones over each
   other; while editing, the hover band marks the one block meant instead. */
.block:hover:not(.highlighted) { background-color: transparent; }
.dev-block-line {
  position: absolute; z-index: var(--z-controls, 20); block-size: 2px; pointer-events: none;
  background: var(--link-color, #174d8b); border-radius: 1px;
}
`);
  handle.hidden = true;
  plus.hidden = true;
  plus.addEventListener("click", () => { if (hovered !== null) requestFor(ADD_EVENT, hovered); });
  // The line shows where the block would go while the pointer is on the +; the palette keeps it after a click.
  plus.addEventListener("pointerenter", () => { showInsertLine(hovered?.el ?? null); });
  plus.addEventListener("pointerleave", () => { if (!paletteOpen()) showInsertLine(null); });
  document.body.append(handle, plus, line, insertLine);
  document.addEventListener("pointermove", onPointerMove);
  document.addEventListener("keydown", onKey);
  document.addEventListener("keydown", onEscape, true);
  registerBusy(() => dragging !== null);
};
