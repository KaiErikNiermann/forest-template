/*
 * Where the lift bar sits (TASK-1.41): docked to the right edge of the viewport (the default), the left
 * edge or the bottom, or floating where it was dropped. It used to sit just above the lifted block, where
 * on a phone it covered the block above, the one a reader looks at to judge where Up will go.
 *
 * - At the left and right edges the buttons are stacked; at the bottom and floating, side by side.
 * - The bar's grip moves it: dragged, it follows the finger or the pointer, and dropped within SNAP_PX of
 *   the left, right or bottom edge it docks there, else it floats where it was dropped (kept inside the
 *   viewport). A tap on the grip (or Enter or Space on it) steps the dock right → bottom → left.
 * - It moves out of its way the fixed chrome it would cover (the TOC's edge tab, the page controls, the build
 *   badge): docked at a side inwards, at the bottom up, floating up or down (the shorter way), sliding on an
 *   ease-out curve, and back again when the bar moves away or is put down (the user's choice over hiding or
 *   avoiding them, 2026-12-01).
 * - The dev panel's "Lift bar" option (theme-ui.ts, `data-lift-dock` on <html>) is the default; where the
 *   grip put it lasts for the session (sessionStorage), until the option changes.
 */

import { glyph } from "../icons";

export type Dock = "right" | "left" | "bottom" | "float";

/** The order a tap on the grip steps through. */
const CYCLE: readonly Dock[] = ["right", "bottom", "left"];
const KEY = "dev-lift-dock";
/** How near an edge (CSS px) a dropped bar docks to it. */
const SNAP_PX = 48;
/** The space between a docked or clamped bar and the viewport's edge. */
const MARGIN_PX = 8;
/** How far a press on the grip moves before it is a drag rather than a tap. */
const DRAG_SLOP_PX = 4;

interface Placement {
  readonly dock: Dock;
  /** A floating bar's top-left corner in the viewport; unused when docked. */
  readonly x: number;
  readonly y: number;
}

const isDock = (v: unknown): v is Dock => v === "right" || v === "left" || v === "bottom" || v === "float";

/** The dev panel's choice, or the right edge. */
const defaultDock = (): Dock => {
  const v = document.documentElement.dataset["liftDock"];
  return v === "left" || v === "bottom" ? v : "right";
};

const load = (): Placement => {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Partial<Placement> | null;
    if (raw !== null && isDock(raw.dock)) return { dock: raw.dock, x: Number(raw.x) || 0, y: Number(raw.y) || 0 };
  } catch { /* a stored value this code did not write */ }
  return { dock: defaultDock(), x: 0, y: 0 };
};

const save = (p: Placement): void => {
  try { sessionStorage.setItem(KEY, JSON.stringify(p)); } catch { /* storage off: the placement lasts for this page */ }
};

/**
 * The edge a bar dropped with the pointer at (`x`, `y`) docks to, or "float" when that is near none. The
 * pointer, not the bar's box: a bar in a row is nearly as wide as a phone, so its box is always near an edge.
 */
export const dockFor = (x: number, y: number, width: number, height: number): Dock => {
  const near: [Dock, number][] = [["left", x], ["right", width - x], ["bottom", height - y]];
  const [edge, distance] = near.reduce((best, cur) => (cur[1] < best[1] ? cur : best), ["float", Infinity]);
  return distance <= SNAP_PX ? edge : "float";
};

export const DOCK_CSS = `
/* Above the build badge (900) that slides out of its way, so a tap on the bar during the slide is the bar's;
   below what an editor opens (its menus, 1000). */
.dev-lift-bar { position: fixed; z-index: 950; }
.dev-lift-bar[data-dock="right"], .dev-lift-bar[data-dock="left"] {
  flex-direction: column; inset-block-start: 50%; translate: 0 -50%;
  max-block-size: calc(100dvh - ${String(2 * MARGIN_PX)}px); overflow-y: auto;
}
.dev-lift-bar[data-dock="right"] { inset-inline-end: ${String(MARGIN_PX)}px; }
.dev-lift-bar[data-dock="left"] { inset-inline-start: ${String(MARGIN_PX)}px; }
.dev-lift-bar[data-dock="bottom"] { inset-block-end: ${String(MARGIN_PX)}px; inset-inline-start: 50%; translate: -50% 0; }
/* In a row the bar must fit a 360 px phone with its grip: the gaps narrower than when stacked. */
:is(.dev-lift-bar[data-dock="bottom"], .dev-lift-bar[data-dock="float"]),
:is(.dev-lift-bar[data-dock="bottom"], .dev-lift-bar[data-dock="float"]) .dev-lift-actions { gap: 4px; }
:is(.dev-lift-bar[data-dock="bottom"], .dev-lift-bar[data-dock="float"]) .dev-lift-actions { padding-inline: 4px; }
:is(.dev-lift-bar[data-dock="right"], .dev-lift-bar[data-dock="left"]) .dev-lift-actions {
  flex-direction: column; padding-inline: 0; padding-block: 8px; border-inline: 0;
  border-block: 1px solid color-mix(in srgb, currentColor 14%, transparent);
}
.dev-lift-grip {
  display: grid; place-items: center; flex: none; padding: 0; border: 0; border-radius: 4px;
  color: color-mix(in srgb, currentColor 60%, transparent); background: transparent;
  touch-action: none; cursor: grab;
}
.dev-lift-bar[data-dragging] .dev-lift-grip { cursor: grabbing; }
/* Where a drag let go here would dock the bar: a translucent grey stand-in of its shape, under the bar. */
.dev-lift-ghost {
  position: fixed; z-index: 949; box-sizing: border-box; pointer-events: none;
  border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: var(--radius-md, 6px);
  background: color-mix(in srgb, gray 28%, transparent);
  opacity: 0; transition: opacity 120ms ease-out;
}
.dev-lift-ghost[data-shown] { opacity: 1; }
.dev-lift-ghost[data-dock="right"], .dev-lift-ghost[data-dock="left"] { inset-block-start: 50%; translate: 0 -50%; }
.dev-lift-ghost[data-dock="right"] { inset-inline-end: ${String(MARGIN_PX)}px; }
.dev-lift-ghost[data-dock="left"] { inset-inline-start: ${String(MARGIN_PX)}px; }
.dev-lift-ghost[data-dock="bottom"] { inset-block-end: ${String(MARGIN_PX)}px; inset-inline-start: 50%; translate: -50% 0; }
@media (prefers-reduced-motion: reduce) { .dev-lift-ghost { transition: none; } }
:is(.dev-lift-bar[data-dock="right"], .dev-lift-bar[data-dock="left"]) .dev-lift-grip { inline-size: 44px; block-size: 24px; }
:is(.dev-lift-bar[data-dock="bottom"], .dev-lift-bar[data-dock="float"]) .dev-lift-grip { inline-size: 24px; block-size: 44px; }
`;

/** Fixed page chrome a docked bar would cover: the TOC's edge tab, the page controls, the build badge. */
const CHROME = ".toc-float-handle, .page-controls, #build-indicator";
/** How long chrome takes to slide out of the bar's way and back, and its curve (an ease-out). */
const SHIFT_MS = 220;
const SHIFT_EASE = "cubic-bezier(0.2, 0, 0, 1)";
const SHIFT_ID = "dev-lift-shift";

/** The chrome moved out of the bar's way, and by how much. */
const shifted = new Map<HTMLElement, { readonly x: number; readonly y: number }>();

const transformOf = (x: number, y: number): string => (x === 0 && y === 0 ? "none" : `translate(${String(x)}px, ${String(y)}px)`);

/**
 * Move `el` by (`x`, `y`), sliding there on the ease-out curve (instantly with reduced motion). On `transform`,
 * which composes with the `translate` the TOC's tab centres itself with, and through the Web Animations API, so
 * the chrome's own CSS transitions are left as they are.
 */
const shiftTo = (el: HTMLElement, x: number, y: number): void => {
  const target = shifted.get(el) ?? { x: 0, y: 0 };
  if (target.x === x && target.y === y) return;
  // From where it is this frame (mid-slide, if it is sliding), so a change of mind does not jump.
  const from = getComputedStyle(el).transform;
  const to = transformOf(x, y);
  for (const a of el.getAnimations()) if (a.id === SHIFT_ID) a.cancel();
  el.style.transform = to === "none" ? "" : to;
  if (x === 0 && y === 0) shifted.delete(el);
  else shifted.set(el, { x, y });
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    // While it slides it may pass over the bar (the TOC's tab is a top-layer popover, above any z-index): it
    // takes no pointer until it has arrived, so a tap on the bar meanwhile reaches the bar.
    el.style.pointerEvents = "none";
    const slide = el.animate([{ transform: from }, { transform: to }], { id: SHIFT_ID, duration: SHIFT_MS, easing: SHIFT_EASE });
    const arrive = (): void => { if (el.getAnimations().every((a) => a.id !== SHIFT_ID || a.playState !== "running")) el.style.removeProperty("pointer-events"); };
    slide.addEventListener("finish", arrive);
    slide.addEventListener("cancel", arrive);
  }
};

/** Everything moved for the bar slides back. */
export const releaseChrome = (): void => {
  for (const el of shifted.keys()) shiftTo(el, 0, 0);
};

/**
 * Slide the chrome a bar docked at `dock` would cover out of its way (TASK-1.41): at a side, inwards by the
 * part it covers plus a gap; at the bottom, up. What it no longer covers (moved away, floating) slides back.
 * Each piece is measured where it sits unmoved.
 */
const displaceChrome = (bar: HTMLElement, dock: Dock): void => {
  const r = bar.getBoundingClientRect();
  for (const el of document.querySelectorAll<HTMLElement>(CHROME)) {
    // Where it sits unmoved: its box less the transform applied this frame, animation included. Taking the
    // shift last asked for instead was wrong mid-slide, so placements during a step flipped the TOC's tab
    // back and forth across the bar, and a tap on Edit landed on the tab (a top-layer popover).
    const live = new DOMMatrixReadOnly(getComputedStyle(el).transform === "none" ? undefined : getComputedStyle(el).transform);
    const b = el.getBoundingClientRect();
    const o = { left: b.left - live.e, right: b.right - live.e, top: b.top - live.f, bottom: b.bottom - live.f };
    const covered = b.width > 0 && o.left < r.right && r.left < o.right && o.top < r.bottom && r.top < o.bottom;
    if (!covered) { shiftTo(el, 0, 0); continue; }
    switch (dock) {
    case "right": {
    shiftTo(el, r.left - MARGIN_PX - o.right, 0);
    break;
    }
    case "left": {
    shiftTo(el, r.right + MARGIN_PX - o.left, 0);
    break;
    }
    case "bottom": {
    shiftTo(el, 0, r.top - MARGIN_PX - o.bottom);
    break;
    }
    default: {
      // Floating: up or down, whichever is the shorter way clear (the TOC's tab sat under a bar dropped
      // across the right edge on a phone, Waydroid 2026-12-01).
      const up = r.top - MARGIN_PX - o.bottom;
      const down = r.bottom + MARGIN_PX - o.top;
      shiftTo(el, 0, Math.abs(up) <= Math.abs(down) ? up : down);
    }
    }
  }
};

/** Make `bar` dockable: its grip is the first child. `place` positions it for the current placement. */
export const attachDock = (bar: HTMLElement): { readonly grip: HTMLButtonElement; readonly place: () => void } => {
  const grip = document.createElement("button");
  grip.type = "button";
  grip.className = "dev-lift-grip";
  grip.dataset["lift"] = "grip";
  const label = "Move the bar: drag it to an edge, or tap to switch edges";
  grip.setAttribute("aria-label", label);
  grip.title = label;
  bar.prepend(grip);
  let placement = load();
  const ghost = document.createElement("div");
  ghost.className = "dev-lift-ghost";
  ghost.setAttribute("aria-hidden", "true");
  document.body.append(ghost);
  /** The bar's size docked at each kind of edge, measured when a drag starts (stacked at a side, a row below). */
  let sizes: Readonly<Record<"side" | "bottom", { readonly w: number; readonly h: number }>> | null = null;
  const measure = (): typeof sizes => {
    const was = bar.dataset["dock"];
    // A floating bar's own position, set inline, would stretch it between its start and a docked edge.
    const start = bar.style.insetInlineStart;
    const top = bar.style.insetBlockStart;
    bar.style.removeProperty("inset-inline-start");
    bar.style.removeProperty("inset-block-start");
    const at = (dock: Dock): { w: number; h: number } => {
      bar.dataset["dock"] = dock;
      return { w: bar.offsetWidth, h: bar.offsetHeight };
    };
    const out = { side: at("right"), bottom: at("bottom") };
    if (was === undefined) delete bar.dataset["dock"];
    else bar.dataset["dock"] = was;
    bar.style.insetInlineStart = start;
    bar.style.insetBlockStart = top;
    return out;
  };
  /** Show the stand-in where letting go at (`x`, `y`) would dock the bar, or hide it where the bar would float. */
  const showGhost = (x: number, y: number): void => {
    const dock = dockFor(x, y, window.innerWidth, window.innerHeight);
    if (dock === "float" || sizes === null) { delete ghost.dataset["shown"]; return; }
    const size = dock === "bottom" ? sizes.bottom : sizes.side;
    ghost.dataset["dock"] = dock;
    ghost.style.inlineSize = `${String(size.w)}px`;
    ghost.style.blockSize = `${String(Math.min(size.h, window.innerHeight - 2 * MARGIN_PX))}px`;
    ghost.dataset["shown"] = "";
  };

  const place = (): void => {
    bar.dataset["dock"] = placement.dock;
    grip.innerHTML = glyph(placement.dock === "left" || placement.dock === "right" ? "grip-horizontal" : "grip-vertical", 18);
    if (placement.dock === "float") {
      const x = Math.min(Math.max(MARGIN_PX, placement.x), window.innerWidth - bar.offsetWidth - MARGIN_PX);
      const y = Math.min(Math.max(MARGIN_PX, placement.y), window.innerHeight - bar.offsetHeight - MARGIN_PX);
      bar.style.insetInlineStart = `${String(x)}px`;
      bar.style.insetBlockStart = `${String(y)}px`;
    } else {
      bar.style.removeProperty("inset-inline-start");
      bar.style.removeProperty("inset-block-start");
    }
    displaceChrome(bar, placement.dock);
    // Chrome can appear or change size after the bar is placed (the TOC's tab is a popover shown once the page
    // has a TOC, the build badge's column grows): seen by a ResizeObserver, which places the bar again.
    for (const el of document.querySelectorAll<HTMLElement>(CHROME)) {
      if (watched.has(el)) continue;
      watched.add(el);
      chromeWatch.observe(el);
    }
  };
  const watched = new WeakSet<HTMLElement>();
  const chromeWatch = new ResizeObserver(() => { if (!bar.hidden) place(); });

  const set = (next: Placement): void => {
    placement = next;
    save(next);
    place();
  };

  // A drag: follows the pointer as a floating bar, and docks or floats where it is dropped.
  let press: { readonly id: number; readonly x: number; readonly y: number; readonly left: number; readonly top: number; moved: boolean } | null = null;
  let afterDrag = false;
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // The moves come to the grip wherever the pointer goes; a pointer that cannot be captured still drags.
    try { grip.setPointerCapture(e.pointerId); } catch { /* not capturable (a synthetic pointer) */ }
    const r = bar.getBoundingClientRect();
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false };
    sizes = measure();
  });
  grip.addEventListener("pointermove", (e) => {
    if (press?.id !== e.pointerId) return;
    const dx = e.clientX - press.x;
    const dy = e.clientY - press.y;
    if (!press.moved && Math.hypot(dx, dy) <= DRAG_SLOP_PX) return;
    press.moved = true;
    bar.dataset["dragging"] = "";
    placement = { dock: "float", x: press.left + dx, y: press.top + dy };
    place();
    showGhost(e.clientX, e.clientY);
  });
  /** The next edge: right → bottom → left. */
  const cycle = (): void => {
    const at = CYCLE.indexOf(placement.dock);
    set({ ...placement, dock: CYCLE[(at + 1) % CYCLE.length] ?? "right" });
  };
  const end = (e: PointerEvent, drop: boolean): void => {
    if (press?.id !== e.pointerId) return;
    const moved = press.moved;
    press = null;
    delete bar.dataset["dragging"];
    delete ghost.dataset["shown"];
    // A press released where it began is a tap: the next edge, here, since Firefox for Android sent no click
    // after a touch on the grip (Waydroid, 2026-12-01). The click that may follow is not a second one.
    if (!moved) { if (drop) { cycle(); afterDrag = true; } return; }
    afterDrag = true;
    if (!drop) { set(load()); return; }
    const r = bar.getBoundingClientRect();
    set({ dock: dockFor(e.clientX, e.clientY, window.innerWidth, window.innerHeight), x: r.left, y: r.top });
  };
  grip.addEventListener("pointerup", (e) => { end(e, true); });
  grip.addEventListener("pointercancel", (e) => { end(e, false); });
  // Enter or Space on the focused grip (a click with no pointer behind it): the next edge. A pointer's click
  // after its press was handled at the press's end.
  grip.addEventListener("click", (e) => {
    if (afterDrag || e.detail !== 0) { afterDrag = false; return; }
    cycle();
  });
  // The dev panel's option changed: it is the placement from now on.
  new MutationObserver(() => {
    try { sessionStorage.removeItem(KEY); } catch { /* nothing stored */ }
    placement = load();
    place();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-lift-dock"] });
  return { grip, place };
};
