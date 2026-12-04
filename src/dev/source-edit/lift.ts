/*
 * Moving blocks by touch (TASK-1.6): touch never drags. Holding a block (or
 * tapping its handle) lifts it in place: marked by a band across the column
 * (region.ts), with Up, Down, Edit, Add, Delete and Done
 * buttons. A tap on Up or Down, or a swipe up or down on the lifted block,
 * steps it to the nearest allowed place above or below (the AST editor's
 * places, as the mouse drag uses). Each step shows on the page at once and
 * the block stays lifted; the steps are written as one move after a quiet
 * moment or when it is put down (pending.ts). Done, Escape or a tap
 * elsewhere puts it down. Edit puts it down, waits for its steps to be
 * written, and opens it in the editor that takes it (core.ts openInEditor), so
 * the edit applies where the block now is. Thresholds and steps: gesture.ts.
 *
 * Mechanics from principled-design's mobile-and-touch notes: the touchmove
 * of a touch that lifted, or that started on the lifted block, is cancelled
 * (so the page does not scroll under a swipe); the long-press menu is
 * suppressed; the click a hold or swipe leaves behind is swallowed, for
 * SWALLOW_MS at most.
 */

import { settleFlips } from "./flip";
import { ADD_EVENT, blockAt, DELETE_EVENT, failMove, fetchSlots, LIFT_EVENT, moveBlock, requestFor, type Block } from "./blocks";
import { addStyles, canOpenInEditor, openInEditor, registerBusy } from "./core";
import { glyph, type GlyphName } from "../icons";
import { HOLD_MS, stepSlot, stillHolding, SWALLOW_MS, swipeOf, type Direction } from "./gesture";
import type { Slot } from "./slots";
import { flush, LANDED_EVENT, settled, STALE_PAGE_EVENT } from "./pending";
import { showRegion, type Region } from "./region";
import { attachDock, DOCK_CSS, releaseChrome } from "./lift-dock";
import { rememberAcrossReload, takeRemembered } from "./views";

/** Where the page lifts a block again across the reload a move causes. */
const PENDING_KEY = "dev-block-lifted";

interface Lifted {
  block: Block;
  readonly region: Region;
  /** The places it may go; null until they arrive, or the reason there are none. */
  slots: Slot[] | string | null;
  moving: boolean;
}

let lifted: Lifted | null = null;

/** The touch in progress: where it began, whether it lifted, whether it began on the lifted block. */
let touch: { readonly id: number; readonly x: number; readonly y: number; readonly t: number; readonly onLifted: boolean; held: boolean; timer: number } | null = null;
let swallowUntil = 0;

const bar = document.createElement("div");
bar.className = "dev-lift-bar";
bar.hidden = true;
const EDIT_LABEL = "Edit this block";
const NO_EDITOR = "This block has no editor";

/** An icon-only button: the glyph, with its name for screen readers and as a tooltip. */
const button = (icon: GlyphName, label: string, name: string): HTMLButtonElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "dev-lift-button";
  b.dataset["lift"] = name;
  b.innerHTML = glyph(icon, 20);
  b.setAttribute("aria-label", label);
  b.title = label;
  return b;
};
const up = button("arrow-up", "Move up", "up");
const down = button("arrow-down", "Move down", "down");
const done = button("check", "Done", "done");
// Adding after the block and deleting it (insert.ts), apart from the moves.
const add = button("plus", "Add a block after this one", "add");
const remove = button("trash-2", "Delete this block", "delete");
// Editing it: what a double tap on the block opens (core.ts openInEditor).
const edit = button("pencil", EDIT_LABEL, "edit");
const actions = document.createElement("span");
actions.className = "dev-lift-actions";
actions.append(edit, add, remove);
bar.append(up, down, actions, done);

// Docked to an edge of the viewport or floating, with a grip to move it (lift-dock.ts, TASK-1.41): no longer
// above the block, where on a phone it covered the block above.
const dock = attachDock(bar);

const placeBar = (): void => {
  if (lifted === null) { bar.hidden = true; releaseChrome(); return; }
  bar.hidden = false;
  dock.place();
};

/** Whether a step `direction` has anywhere to go; Up and Down are disabled where not. */
const target = (direction: Direction): Slot | undefined => {
  if (lifted === null || !Array.isArray(lifted.slots)) return undefined;
  // Where the block is, not a frame of its slide there.
  settleFlips();
  const rect = lifted.block.el.getBoundingClientRect();
  return stepSlot(lifted.slots, rect.top + window.scrollY, rect.bottom + window.scrollY, direction);
};

const refreshButtons = (): void => {
  for (const [b, d] of [[up, "up"], [down, "down"]] as const) {
    const unavailable = lifted === null || lifted.moving || target(d) === undefined;
    b.disabled = unavailable;
    b.setAttribute("aria-disabled", String(unavailable));
  }
  // No editor takes this kind of block: the button stays, disabled, and says why.
  const editable = lifted !== null && canOpenInEditor(lifted.block.el);
  edit.disabled = !editable;
  edit.setAttribute("aria-disabled", String(!editable));
  edit.title = editable ? EDIT_LABEL : NO_EDITOR;
  edit.setAttribute("aria-label", edit.title);
  // For anyone watching (the browser tests wait on it): how many places it may go.
  if (lifted !== null && Array.isArray(lifted.slots)) bar.dataset["slots"] = String(lifted.slots.length);
  else delete bar.dataset["slots"];
};

const putDown = (): void => {
  if (lifted === null) return;
  const { file } = lifted.block;
  lifted.block.el.classList.remove("dev-block-lifted");
  lifted.region.remove();
  lifted = null;
  bar.hidden = true;
  releaseChrome();
  refreshButtons();
  // Put down: the steps it took are written now, not after the quiet moment.
  void flush(file);
};

/** Fetch where the lifted block may go from where it is now; false when it was put down meanwhile or there is nowhere. */
const refreshSlots = async (current: Lifted): Promise<boolean> => {
  const found = await fetchSlots(current.block);
  if (lifted !== current) return false;
  if (typeof found === "string") { current.slots = found; failMove(current.block, found); putDown(); return false; }
  current.block = found.block;
  current.slots = found.slots;
  placeBar();
  refreshButtons();
  return true;
};

const lift = async (block: Block): Promise<void> => {
  if (lifted?.block.el === block.el) return;
  putDown();
  block.el.classList.add("dev-block-lifted");
  const current: Lifted = { block, region: showRegion(block.el), slots: null, moving: false };
  lifted = current;
  navigator.vibrate?.(10);
  placeBar();
  refreshButtons();
  await refreshSlots(current);
};

/** Put the block down, wait for its moves to be written, then open it in its editor, where it is now. */
const editLifted = async (): Promise<void> => {
  const block = lifted?.block;
  if (block === undefined || !canOpenInEditor(block.el)) return;
  putDown();
  await settled(block.file);
  if (!await openInEditor(block.el)) failMove(block, NO_EDITOR);
};

const step = async (direction: Direction): Promise<void> => {
  const current = lifted;
  const slot = target(direction);
  if (current === null || slot === undefined || current.moving) return;
  current.moving = true;
  refreshButtons();
  const moved = await moveBlock(current.block, slot.target);
  current.moving = false;
  if (!moved.ok) { failMove(current.block, moved.reason); refreshButtons(); return; }
  if (!moved.staged) {
    // Written at once (the page could not show the place): the rebuild reloads
    // the page, and the block is lifted again there.
    if (moved.movedId !== null) rememberAcrossReload(PENDING_KEY, current.block.file, moved.movedId);
    lifted = null;
    return;
  }
  // On the page already, written after a quiet moment; the band and the bar
  // slid with it (flip.ts followers). From here, where may it go next.
  await refreshSlots(current);
};

/** After the reload a move caused: lift the moved block again. */
const liftPending = async (): Promise<void> => {
  const kept = await takeRemembered(PENDING_KEY);
  if (kept === null) return;
  kept.el.scrollIntoView({ block: "center" });
  await lift(kept);
};

// ---- the gesture

const onPointerDown = (event: PointerEvent): void => {
  if (event.pointerType !== "touch" || !event.isPrimary) return;
  const target = event.target as Element;
  if (bar.contains(target)) return;
  const onLifted = lifted !== null && lifted.block.el.contains(target);
  // A tap elsewhere puts the lifted block down (and may start a new hold).
  if (lifted !== null && !onLifted) putDown();
  const started = { id: event.pointerId, x: event.clientX, y: event.clientY, t: event.timeStamp, onLifted, held: false, timer: 0 };
  if (!onLifted) {
    started.timer = window.setTimeout(() => {
      if (touch !== started) return;
      started.held = true;
      void blockAt(target).then((block) => { if (block !== null && touch === started) void lift(block); });
    }, HOLD_MS);
  }
  touch = started;
};

const onPointerMove = (event: PointerEvent): void => {
  if (touch?.id !== event.pointerId || touch.held || touch.onLifted) return;
  if (!stillHolding(event.clientX - touch.x, event.clientY - touch.y)) {
    // The finger is scrolling: no hold.
    window.clearTimeout(touch.timer);
    touch = null;
  }
};

const onPointerUp = (event: PointerEvent): void => {
  const ended = touch;
  if (ended?.id !== event.pointerId) return;
  touch = null;
  window.clearTimeout(ended.timer);
  if (ended.held) { swallowUntil = event.timeStamp + SWALLOW_MS; return; }
  if (!ended.onLifted || lifted === null) return;
  const swipe = swipeOf(event.clientX - ended.x, event.clientY - ended.y, event.timeStamp - ended.t, lifted.block.el.getBoundingClientRect().height);
  if (swipe === null) return;
  swallowUntil = event.timeStamp + SWALLOW_MS;
  void step(swipe);
};

const onPointerCancel = (event: PointerEvent): void => {
  if (touch?.id !== event.pointerId) return;
  window.clearTimeout(touch.timer);
  touch = null;
};

/**
 * Scrolling is decided per touch, and touch-action set after a touch began
 * does nothing: cancel the touchmove of a touch that lifted or that swipes
 * the lifted block (the finger stayed within the hold's slop, so the browser
 * had not started scrolling yet).
 */
const onTouchMove = (event: TouchEvent): void => {
  if (touch !== null && (touch.held || touch.onLifted) && event.cancelable) event.preventDefault();
};

const onContextMenu = (event: Event): void => {
  if (touch?.held === true || (lifted !== null && lifted.block.el.contains(event.target as Node))) event.preventDefault();
};

const onClick = (event: MouseEvent): void => {
  if (event.timeStamp < swallowUntil) {
    event.preventDefault();
    event.stopPropagation();
    swallowUntil = 0;
  }
};

const onKey = (event: KeyboardEvent): void => {
  if (event.key === "Escape" && lifted !== null) putDown();
};

export const initLift = (): void => {
  addStyles(DOCK_CSS);
  addStyles(`
/* The mark is the band (region.ts); the block itself only stops the page's own touch handling. */
.dev-block-lifted {
  touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
}
.dev-lift-bar {
  display: flex; gap: 8px; padding: 4px;
  background: var(--bg-color, #fff); border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  border-radius: var(--radius-md, 6px); box-shadow: 0 6px 20px color-mix(in srgb, #000 18%, transparent);
  font: 500 0.9375rem/1 system-ui, sans-serif;
}
.dev-lift-bar[hidden] { display: none; }
/* Add and delete are a different kind of action from the moves: a group of their own between hairlines. */
.dev-lift-actions { display: flex; gap: 8px; padding-inline: 8px; border-inline: 1px solid color-mix(in srgb, currentColor 14%, transparent); }
.dev-lift-button {
  display: grid; place-items: center; block-size: 44px; inline-size: 44px; padding: 0; border: 0; border-radius: 4px;
  color: var(--text-color, #1b1b21); background: color-mix(in srgb, var(--link-color, #174d8b) 10%, transparent);
  font: inherit; touch-action: manipulation;
}
.dev-lift-button svg { flex: none; }
.dev-lift-button:disabled { opacity: 0.45; }
`);
  document.body.append(bar);
  for (const [b, d] of [[up, "up"], [down, "down"]] as const) b.addEventListener("click", () => { void step(d); });
  done.addEventListener("click", putDown);
  edit.addEventListener("click", () => { void editLifted(); });
  for (const [b, name] of [[add, ADD_EVENT], [remove, DELETE_EVENT]] as const) {
    b.addEventListener("click", () => {
      const block = lifted?.block;
      if (block === undefined) return;
      putDown();
      requestFor(name, block, true);
    });
  }
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointermove", onPointerMove, true);
  document.addEventListener("pointerup", onPointerUp, true);
  document.addEventListener("pointercancel", onPointerCancel, true);
  document.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
  document.addEventListener("contextmenu", onContextMenu, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey);
  document.addEventListener(LIFT_EVENT, (event) => { void lift((event as CustomEvent<Block>).detail); });
  // This page is stale until the rebuild reloads it: put the block down, so the reload can come.
  document.addEventListener(STALE_PAGE_EVENT, (event) => {
    if (lifted !== null && (event as CustomEvent<string>).detail === lifted.block.file) putDown();
  });
  // A write landed: the lifted block's node may have a new id, and its places a new base.
  document.addEventListener(LANDED_EVENT, (event) => {
    const current = lifted;
    if (current !== null && (event as CustomEvent<string>).detail === current.block.file && !current.moving) void refreshSlots(current);
  });
  window.addEventListener("scroll", placeBar, { passive: true });
  window.addEventListener("resize", placeBar);
  // While lifted the page holds its live reload, except for the reload a move asked for.
  registerBusy(() => lifted !== null);
  void liftPending();
};
