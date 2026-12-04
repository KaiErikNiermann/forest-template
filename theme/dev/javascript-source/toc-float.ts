/**
 * toc-float.ts — the table of contents as a floating panel at the right edge.
 *
 * A faint chevron sits at the right edge, centred vertically, on every page
 * with a TOC. It opens a frosted panel holding a clone of the TOC list. How the
 * panel appears depends on whether there is room for it beside the article:
 *
 * - No room (phones, narrow windows): the panel covers the text, so it opens
 *   only on request: a click or tap on the chevron, or a leftward swipe that
 *   starts at the right edge. A rightward swipe on the panel, Escape, a press
 *   outside, or following an entry closes it.
 * - Room beside the article: scrolling brings the panel up ("peek") so you see
 *   where you are, and it fades out a moment after the scrolling stops. Hovering
 *   it keeps it up; clicking it, or the chevron, pins it until the chevron is
 *   clicked again or Escape is pressed.
 *
 * While the real TOC is itself on screen, the chevron and the panel both step
 * aside: two copies of the same list side by side, one frosted over the other,
 * only look like a glitch.
 *
 * The chevron brightens while the page scrolls, so it is easy to find when one
 * is looking for it and quiet otherwise. Chevron and panel are
 * `popover="manual"` elements, so they render in the top layer, above every
 * stacking context of the page. The panel holds a clone of the list (ids
 * stripped), so the real TOC stays where it is; toc-current.ts marks the
 * current section in both, and this keeps it in view inside the panel.
 *
 * After the floating contents of the weatherspark client mod.
 */

/** How long a peek lingers after the last scroll, in ms. */
const PEEK_MS = 1200;
/** Width of the right-edge strip a swipe must start in, in CSS px. */
const EDGE_PX = 28;
/** Horizontal travel that counts as a swipe, in CSS px. */
const SWIPE_PX = 40;
/** Space kept between the article and the panel for it to count as "beside", in CSS px. */
const BESIDE_GAP_PX = 16;
/**
 * How much of the real TOC must be visible for it to count as on screen: this
 * fraction of the viewport height, or all of it if it is shorter. A sliver at
 * the edge of the screen does not count, so the chevron does not blink out
 * while the last line of the TOC scrolls by.
 */
const TOC_VISIBLE_FRACTION = 0.25;

export const CURRENT_CHANGE_EVENT = "toc-current-change";

type State = "closed" | "peek" | "open";

const SVG_NS = "http://www.w3.org/2000/svg";

/** A left-pointing chevron, taller than wide: it reads as "something to the side". */
const chevron = (): SVGSVGElement => {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 12 32",
    "aria-hidden": "true",
    class: "toc-float-handle__icon",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.5",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  })) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M9 4 3 16l6 12");
  svg.append(path);
  return svg;
};

/** Strip ids from a cloned subtree; two copies of the TOC must not duplicate ids. */
const stripIds = (root: Element): void => {
  root.removeAttribute("id");
  for (const el of root.querySelectorAll("[id]")) el.removeAttribute("id");
};

/** Tracks one touch from its start; calls `done` with the horizontal travel. */
const onSwipe = (target: EventTarget, starts: (t: Touch) => boolean, done: (dx: number) => void): void => {
  let startX: number | null = null;
  target.addEventListener("touchstart", (e) => {
    const { touches } = e as TouchEvent;
    const t = touches[0];
    startX = t && touches.length === 1 && starts(t) ? t.clientX : null;
  }, { passive: true });
  target.addEventListener("touchend", (e) => {
    const t = (e as TouchEvent).changedTouches[0];
    if (startX !== null && t) done(t.clientX - startX);
    startX = null;
  }, { passive: true });
};

/** A CSS length custom property (`20rem`, `24px`) on :root, in CSS px. */
const rootLengthPx = (name: string): number => {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const value = Number.parseFloat(raw);
  if (raw.endsWith("rem")) return value * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return value;
};

/** What the current page offers the panel; null on a page without a TOC. */
interface Live {
  readonly article: HTMLElement | null;
  /** The real TOC's inner block, the thing whose visibility the panel steps aside for. */
  readonly realToc: HTMLElement;
}

let refresh: (() => void) | null = null;

/**
 * Build the chevron and panel and bind every document and window listener,
 * once. They are not attached to the page until `refreshTocFloat` finds a TOC.
 */
export const setupTocFloat = (): void => {
  if (refresh) return;
  let live: Live | null = null;

  // ---- elements -------------------------------------------------------------
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "toc-float-handle";
  handle.popover = "manual";
  handle.setAttribute("aria-label", "Table of contents");
  handle.setAttribute("title", "Table of contents");
  handle.setAttribute("aria-expanded", "false");
  handle.append(chevron());

  const panel = document.createElement("nav");
  panel.id = "toc-float";
  panel.className = "toc-float frost-surface";
  panel.popover = "manual";
  panel.setAttribute("aria-label", "Table of contents");
  handle.setAttribute("aria-controls", panel.id);

  const body = document.createElement("div");
  body.className = "toc-float__body";
  panel.append(body);

  // ---- state ----------------------------------------------------------------
  let state: State = "closed";
  let hovering = false;
  let tocOnScreen = false;
  let lingerTimer = 0;
  let fadeTimer = 0;

  /** Whether the panel fits between the article and the chevron. */
  const roomBeside = (): boolean => {
    const article = live?.article;
    if (!article) return false;
    const free = window.innerWidth - article.getBoundingClientRect().right;
    return free >= rootLengthPx("--toc-float-inline") + rootLengthPx("--toc-handle-hit-inline") + BESIDE_GAP_PX;
  };

  /**
   * Whether a page menu is open (an element marked `data-page-menu` with
   * `data-open="true"`, such as the dev settings panel). The panel would sit
   * over it, so it does not peek then, and opening one closes it.
   */
  const menuOpen = (): boolean => document.querySelector('[data-page-menu][data-open="true"]') !== null;

  /** Scroll the panel so the current section's entry is in view. */
  const keepCurrentInView = (): void => {
    const current = body.querySelector<HTMLElement>(".link[aria-current]");
    if (!current) return;
    const box = body.getBoundingClientRect();
    const row = current.getBoundingClientRect();
    if (row.top >= box.top && row.bottom <= box.bottom) return;
    body.scrollTop += row.top - box.top - (box.height - row.height) / 2;
  };

  const show = (next: Exclude<State, "closed">): void => {
    if (tocOnScreen) return;
    clearTimeout(fadeTimer);
    delete panel.dataset.fading;
    if (!panel.matches(":popover-open")) panel.showPopover();
    state = next;
    panel.dataset.state = next;
    handle.setAttribute("aria-expanded", next === "open" ? "true" : "false");
    keepCurrentInView();
  };

  const hide = (): void => {
    clearTimeout(lingerTimer);
    if (state === "closed") return;
    state = "closed";
    panel.dataset.state = "closed";
    handle.setAttribute("aria-expanded", "false");
    // Fade, then leave the top layer. The duration comes from the stylesheet;
    // under reduced motion it is near zero.
    panel.dataset.fading = "";
    const fadeMs = Number.parseFloat(getComputedStyle(panel).transitionDuration) * 1000;
    fadeTimer = window.setTimeout(() => {
      if (state !== "closed") return;
      delete panel.dataset.fading;
      if (panel.matches(":popover-open")) panel.hidePopover();
    }, fadeMs);
  };

  /** Start (or restart) the countdown that ends a peek. */
  const linger = (): void => {
    clearTimeout(lingerTimer);
    lingerTimer = window.setTimeout(() => {
      if (state === "peek" && !hovering) hide();
    }, PEEK_MS);
  };

  // ---- chevron and panel ------------------------------------------------------
  handle.addEventListener("click", () => {
    if (state === "open") hide();
    else show("open");
  });

  panel.addEventListener("pointerenter", () => {
    hovering = true;
    clearTimeout(lingerTimer);
  });
  panel.addEventListener("pointerleave", () => {
    hovering = false;
    if (state === "peek") linger();
  });

  panel.addEventListener("click", (e) => {
    const entry = e.target instanceof Element && e.target.closest("a, .link");
    // Beside the article a click pins a peek. Over the text, following an entry
    // closes the panel, since it covers what the entry jumps to.
    if (entry && !roomBeside()) hide();
    else if (state === "peek") show("open");
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || state === "closed") return;
    const hadFocus = panel.contains(document.activeElement);
    hide();
    if (hadFocus) handle.focus();
  });

  // A press outside closes the panel only where it covers the text; beside the
  // article a pinned panel stays until it is dismissed.
  document.addEventListener("pointerdown", (e) => {
    const t = e.target;
    if (state === "closed" || roomBeside() || !(t instanceof Node)) return;
    if (!panel.contains(t) && !handle.contains(t)) hide();
  });

  // Swipe in from the right edge opens; swipe right on the panel closes.
  onSwipe(
    document,
    (t) => live !== null && state !== "open" && t.clientX >= window.innerWidth - EDGE_PX,
    (dx) => { if (dx <= -SWIPE_PX) show("open"); },
  );
  onSwipe(panel, () => true, (dx) => { if (dx >= SWIPE_PX) hide(); });

  // ---- scrolling ----------------------------------------------------------------
  let peekTimer = 0;
  window.addEventListener("scroll", () => {
    if (!live) return;
    syncRealToc();
    handle.dataset.peek = "";
    clearTimeout(peekTimer);
    peekTimer = window.setTimeout(() => { delete handle.dataset.peek; }, PEEK_MS);

    if (state === "open" || tocOnScreen || !roomBeside() || menuOpen()) return;
    show("peek");
    if (!hovering) linger();
  }, { passive: true });

  // A panel opened beside the article, peeking or pinned, would be left over the
  // text once the window narrows past the point where it fits (a resized window,
  // a rotated phone, DevTools switching to a device size). Close it on that
  // change. A panel opened in the compact layout stays open while it stays compact.
  let beside = roomBeside();
  window.addEventListener("resize", () => {
    if (!live) return;
    const now = roomBeside();
    if (beside && !now) hide();
    beside = now;
  });

  // A page menu opening takes the space the panel would cover: close a peek or pinned panel.
  new MutationObserver(() => { if (menuOpen()) hide(); })
    .observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-open"] });

  document.addEventListener(CURRENT_CHANGE_EVENT, () => {
    if (state !== "closed") keepCurrentInView();
  });

  // ---- the real TOC on screen ------------------------------------------------
  // Measured on the TOC's inner block, not `nav#toc`: the nav is a grid item
  // stretched to the full height of the article, so it would count as on screen
  // almost everywhere.
  const syncRealToc = (): void => {
    if (!live) return;
    const r = live.realToc.getBoundingClientRect();
    const visible = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    const onScreen = visible >= Math.min(r.height, window.innerHeight * TOC_VISIBLE_FRACTION);
    if (onScreen === tocOnScreen) return;
    tocOnScreen = onScreen;
    if (onScreen) {
      hide();
      handle.dataset.away = "";
    } else {
      delete handle.dataset.away;
    }
  };
  // On scroll it is called at the start of the peek handler, so a scroll that
  // brings the real TOC into view never peeks first.
  window.addEventListener("resize", syncRealToc);

  // ---- the page's TOC -----------------------------------------------------------
  refresh = (): void => {
    const toc = document.querySelector<HTMLElement>("nav#toc");
    const list = toc?.querySelector("ul");
    if (!toc || !list) {
      live = null;
      clearTimeout(lingerTimer);
      clearTimeout(fadeTimer);
      state = "closed";
      hovering = false;
      delete panel.dataset.fading;
      delete handle.dataset.peek;
      if (handle.isConnected) { handle.remove(); panel.remove(); }
      return;
    }
    live = {
      article: document.querySelector<HTMLElement>("#grid-wrapper > article"),
      realToc: toc.querySelector<HTMLElement>("div.block") ?? list,
    };
    const clone = list.cloneNode(true);
    if (clone instanceof Element) {
      stripIds(clone);
      body.replaceChildren(clone);
    }
    if (!handle.isConnected) {
      document.body.append(handle, panel);
      handle.showPopover();
    }
    // A new page starts with the panel closed and the real TOC's position unknown.
    tocOnScreen = false;
    delete handle.dataset.away;
    syncRealToc();
  };
};

/** Rebuild the panel from the page's current `nav#toc`, or remove it if there is none. */
export const refreshTocFloat = (): void => { refresh?.(); };
