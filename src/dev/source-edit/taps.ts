/*
 * What a touch means on the page in dev mode, kept the same for every kind of
 * content: a tap reads (a link, a symbol's note, a footnote), a double tap
 * edits what is under the finger (a paragraph's text or a formula), and a hold
 * lifts the block (lift.ts). Desktop keeps its own: a click on a formula or a
 * double-click on a paragraph edits.
 */

import { addStyles } from "./core";
import { HOLD_MS, isDoubleTap, stillHolding, type Tap } from "./gesture";

// A double tap on the text edits it, so the browser must not take it as a zoom
// (pinching still zooms). This also stops the browser waiting for a second tap
// before it sends the first one's click.
addStyles("article { touch-action: manipulation; }");

/** Given what was tapped and where (viewport coordinates); true when it took the double tap. */
type Handler = (target: Element, at: { readonly x: number; readonly y: number }) => boolean;

const handlers: Handler[] = [];
let kind = "mouse";
let down: (Tap & { readonly target: EventTarget | null }) | null = null;
let previous: Tap | null = null;

/** Whether the last pointer pressed was a finger (a browser's synthetic click or dblclick after it is then not the mouse's). */
export const lastPointerWasTouch = (): boolean => kind === "touch";

/** Call `handler` with the target of each double tap until one returns true. */
export const onDoubleTap = (handler: Handler): void => { handlers.push(handler); };

document.addEventListener("pointerdown", (event) => {
  kind = event.pointerType;
  down = event.pointerType === "touch" && event.isPrimary ? { x: event.clientX, y: event.clientY, at: event.timeStamp, target: event.target } : null;
}, true);

document.addEventListener("pointerup", (event) => {
  const start = down;
  down = null;
  if (start === null || event.pointerType !== "touch") return;
  // A hold or a drag is not a tap.
  if (event.timeStamp - start.at >= HOLD_MS || !stillHolding(event.clientX - start.x, event.clientY - start.y)) { previous = null; return; }
  const tap: Tap = { x: event.clientX, y: event.clientY, at: event.timeStamp };
  if (!isDoubleTap(previous, tap)) { previous = tap; return; }
  previous = null;
  if (!(start.target instanceof Element)) return;
  for (const handler of handlers) if (handler(start.target, { x: event.clientX, y: event.clientY })) { event.preventDefault(); return; }
}, true);
