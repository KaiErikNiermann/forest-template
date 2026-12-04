/*
 * Dev-only visual styling for tables & figures (strict TypeScript).
 *
 * Served — type-stripped by esbuild — at /__dev/style-ui.js by the dev server
 * (server.ts), injected only for a trusted peer (server.ts isTrustedPeer); never part of the published output.
 * Decorates each
 *   figure.embed-image[data-style-id],  table.data-table[data-style-id]  and
 *   figure.tex-figure[data-style-id]    (\texfig / \ltexfig / \algo)
 * on hover with a small toolbar (align L/C/R + width %) and drag handles (a
 * side-agnostic right-edge width handle, and per-column handles on tables —
 * Notion-grow). A LaTeX figure is width-only: the SVG carries its own aspect
 * ratio, so height auto-scales, and it keeps its CSS centering.
 *
 * Live preview applies inline styles; on commit it POSTs the
 * serialized style to /__dev/style, which appends/replaces the
 * `\meta{style:<id>}{…}` frontmatter line. No body markup is touched.
 *
 * That write triggers a rebuild, and the rebuild broadcasts a reload — so this
 * module also owns the timing that keeps the reload from landing mid-edit: it
 * coalesces writes per style id, publishes `window.__styleUi.busy()` for the
 * dev script to poll before reloading, and beacons anything still queued on
 * pagehide so no adjustment is ever lost.
 *
 * Typechecked via src/dev/tsconfig.json (DOM lib); excluded from the Node
 * program in the root tsconfig.
 */

import { glyph } from "./icons";

type Align = "left" | "center" | "right";

interface StyleState {
  align: Align | null;
  width: number | null; // percent
  cols: number[] | null; // per-column px widths (tables only)
}

interface ColHandle {
  readonly el: HTMLDivElement;
  readonly cell: HTMLElement;
}

interface Overlay {
  readonly root: HTMLDivElement;
  readonly bar: HTMLDivElement;
  readonly edge: HTMLDivElement;
  readonly widthInput: HTMLInputElement;
  readonly cols: readonly ColHandle[];
}

(() => {
  "use strict";
  // Only the dev server serves this module, and only to a trusted peer (server.ts isTrustedPeer).
  const win = window as Window & { __styleUiLoaded?: boolean };
  if (win.__styleUiLoaded) return;
  win.__styleUiLoaded = true;

  const SELECTOR = "figure.embed-image[data-style-id], table.data-table[data-style-id],"
    + " figure.tex-figure[data-style-id]";
  const MIN_WIDTH = 10; // %
  const MIN_COL = 24; // px

  // Interaction buffering. A write lands in the tree file, chokidar picks it up,
  // and the dev server runs a full forester build whose "reload" broadcast would
  // otherwise yank the page out from under a still-adjusting user. So: coalesce
  // writes, and stay "busy" for a beat after the last interaction — the dev
  // script polls `busy()` and holds its reload until we're actually idle.
  const COMMIT_DEBOUNCE = 500; // ms after the last change before POSTing
  const IDLE_GRACE = 4000; // ms of quiet before a deferred reload may fire
  const HIDE_GRACE = 700; // ms the overlay survives after the pointer leaves

  // The overlay layers *between* the prose and the site's hover popovers:
  // clearly above the table it decorates (and above .page-controls, z-index 20),
  // but under .symref-preview / .footnote-preview (z-index 30 in theme/style.css)
  // so a notation or symbol-def box opened over a table is never sliced by a
  // column handle. Both are position:fixed children of <body>, i.e. the same
  // stacking context, so the comparison is direct. The toast keeps its own
  // above-everything z-index — it's a status message, not part of the block.
  const Z_OVERLAY = 25;

  const ALIGNS: ReadonlySet<string> = new Set(["left", "center", "right"]);
  const isAlign = (s: string): s is Align => ALIGNS.has(s);

  /*
   * Chrome. The toolbar floats over the prose, so it follows the page's theme
   * rather than imposing a fixed dark skin: every colour is one of the site's
   * own :root tokens, which theme/style.css re-points under
   * :root[data-theme='dark'] — so a theme switch repaints this for free.
   *
   * The drag handles are the one thing that can't be tokenised: they lie over
   * arbitrary content, so they need a colour that survives both themes without
   * knowing what is underneath. A neutral grey at 50% is that colour — it is
   * the same trick `.page-control` uses (`rgba(127,127,127,.4)`), and it reads
   * as an affordance rather than as decoration. Which handle you have is told
   * by where it is (block's right edge = width, interior = a column boundary)
   * and by the cursor, not by hue.
   */
  const CHROME_CSS = `
.dev-style-bar {
  position: fixed; pointer-events: auto;
  display: flex; gap: 4px; align-items: center;
  padding: 4px 6px; border-radius: 7px;
  background: var(--bg-color, #fff);
  color: var(--text-color, #1b1b21);
  border: 1px solid var(--code-border-color, rgba(12,23,64,.12));
  box-shadow: 0 6px 18px var(--code-shadow-color, rgba(10,22,60,.18));
}
.dev-style-btn {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 24px; height: 24px; padding: 0 5px;
  border: 1px solid var(--code-border-color, rgba(12,23,64,.12));
  border-radius: 4px; cursor: pointer;
  font: 12px system-ui, sans-serif;
  background: var(--surface-color, rgba(0,100,100,.04));
  color: var(--text-color, #1b1b21);
}
.dev-style-btn:hover { background: var(--surface-hover, rgba(0,100,255,.06)); }
.dev-style-btn:focus-visible {
  outline: 2px solid var(--link-color, #174d8b); outline-offset: 2px;
}
.dev-style-btn[aria-pressed="true"] {
  background: var(--link-color, #174d8b);
  border-color: var(--link-color, #174d8b);
  color: var(--bg-color, #fff);
}
.dev-style-width {
  width: 42px; height: 22px; padding: 0 4px;
  border: 1px solid var(--code-border-color, rgba(12,23,64,.12));
  border-radius: 4px;
  font: 12px ui-monospace, monospace;
  background: var(--surface-color, rgba(0,100,100,.04));
  color: var(--text-color, #1b1b21);
}
/* No spinners: the width is set by dragging the edge or by typing, never by
   nudging one percent at a time, and the arrows only ate space in a toolbar
   whose whole job is to stay out of the way. */
.dev-style-width { -moz-appearance: textfield; appearance: textfield; }
.dev-style-width::-webkit-outer-spin-button,
.dev-style-width::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }

/*
 * Drag handles. The hit area spans the whole edge it serves, but what is drawn
 * is a hairline for the edge itself plus a short round-capped grip at its
 * middle — the grip says "take hold here" without painting a rule down the
 * page, which a full-height coloured bar did. The 1px ring around the grip is
 * what keeps it visible over a dark figure or a filled table cell.
 */
.dev-style-handle {
  position: fixed; pointer-events: auto;
  width: 9px; display: flex; align-items: center; justify-content: center;
}
.dev-style-handle::before {
  content: ""; position: absolute; top: 0; bottom: 0; left: 50%;
  width: 1px; transform: translateX(-50%);
  background: rgba(127, 127, 127, .3);
}
.dev-style-handle::after {
  content: ""; position: relative;
  width: 4px; height: min(30px, 55%); border-radius: 999px;
  background: rgba(127, 127, 127, .55);
  box-shadow: 0 0 0 1px var(--bg-color, #fff);
  transition: background .12s ease, width .12s ease;
}
.dev-style-handle:hover::before { background: rgba(127, 127, 127, .5); }
.dev-style-handle:hover::after {
  width: 5px;
  background: var(--link-color, #174d8b);
}
.dev-style-handle--width { cursor: ew-resize; }
.dev-style-handle--col { cursor: col-resize; }
.dev-style-toast {
  position: fixed; bottom: 84px; right: 12px; z-index: 100001;
  max-width: 40ch; padding: 6px 10px; border-radius: 6px;
  font: 12px/1.4 system-ui, sans-serif;
  background: var(--link-color, #174d8b);
  color: var(--bg-color, #fff);
  box-shadow: 0 6px 20px var(--code-shadow-color, rgba(10,22,60,.18));
  opacity: 0; transition: opacity .25s;
}
/* Failure stays red in both themes — it's a status, not a surface. */
.dev-style-toast--err { background: #b91c1c; color: #fff; }
`;

  const chrome = document.createElement("style");
  chrome.id = "__dev-style-ui";
  chrome.textContent = CHROME_CSS;
  document.head.append(chrome);

  // Per-block state, kept off the DOM (no monkey-patching of element properties).
  const stateMap = new WeakMap<HTMLElement, StyleState>();

  // ---- lucide-style text-align icons (left / center / right) ----------------
  const SVG_LEFT = glyph("align-left", 14);
  const SVG_CENTER = glyph("align-center", 14);
  const SVG_RIGHT = glyph("align-right", 14);

  // ---- toast ----------------------------------------------------------------
  const toast = (msg: string, ok = true): void => {
    const t = document.createElement("div");
    t.textContent = msg;
    t.className = ok ? "dev-style-toast" : "dev-style-toast dev-style-toast--err";
    document.body.append(t);
    requestAnimationFrame(() => { t.style.opacity = "1"; });
    setTimeout(() => { t.style.opacity = "0"; setTimeout(() => { t.remove(); }, 300); }, 2200);
  };

  // ---- style state <-> data-style string ------------------------------------
  const parseStyle = (s: string | null): StyleState => {
    const st: StyleState = { align: null, width: null, cols: null };
    if (!s) return st;
    for (const tok of s.split(" ")) {
      const i = tok.indexOf("=");
      if (i === -1) continue;
      const k = tok.slice(0, i);
      const v = tok.slice(i + 1);
      switch (k) {
      case "align": { if (isAlign(v)) st.align = v; 
      break;
      }
      case "width": { const n = Number.parseFloat(v); if (!Number.isNaN(n)) st.width = n; 
      break;
      }
      case "cols": { const c = v.split(",").map(Number).filter((n) => n > 0); if (c.length > 0) st.cols = c; 
      break;
      }
      // No default
      }
    }
    return st;
  };
  const serialize = (st: StyleState): string => {
    const p: string[] = [];
    if (st.align) p.push("align=" + st.align);
    if (st.width !== null && !Number.isNaN(st.width)) p.push("width=" + Math.round(st.width));
    if (st.cols && st.cols.length > 0) p.push("cols=" + st.cols.map((n) => Math.round(n)).join(","));
    return p.join(" ");
  };
  const stateOf = (b: HTMLElement): StyleState => {
    let st = stateMap.get(b);
    if (!st) { st = parseStyle(b.dataset.style ?? null); stateMap.set(b, st); }
    return st;
  };

  // ---- live application (mirrors the renderer) ------------------------------
  const isTable = (b: HTMLElement): b is HTMLTableElement => b.tagName === "TABLE";
  const isTexFig = (b: HTMLElement): boolean => b.classList.contains("tex-figure");
  // The element that actually carries the width. A \ltexfig diagram is sized
  // through its `a.quiver-link` wrapper (an inline-block, so a percentage on the
  // img inside would resolve against the shrink-wrapped anchor, i.e. against the
  // diagram's intrinsic width, not the text column) — mirrors sizeTexFigure in
  // src/build/render/content.ts, which is what the rebuild will emit.
  const sizingEl = (b: HTMLElement): HTMLElement =>
    (isTable(b) ? b : b.querySelector("a.quiver-link") ?? b.querySelector("img") ?? b);

  const applyAlign = (el: HTMLElement, align: Align | null): void => {
    el.style.marginLeft = ""; el.style.marginRight = ""; el.style.marginInline = "";
    switch (align) {
    case "left": { el.style.marginRight = "auto"; el.style.marginLeft = "0"; 
    break;
    }
    case "right": { el.style.marginLeft = "auto"; el.style.marginRight = "0"; 
    break;
    }
    case "center": { el.style.marginInline = "auto"; 
    break;
    }
    // No default
    }
  };
  const ensureColgroup = (t: HTMLTableElement, cols: readonly number[]): void => {
    let cg = t.querySelector("colgroup");
    if (!cg) { cg = document.createElement("colgroup"); t.insertBefore(cg, t.firstChild); }
    while (cg.children.length < cols.length) cg.append(document.createElement("col"));
    while (cg.children.length > cols.length) cg.lastElementChild?.remove();
    for (const [i, wpx] of cols.entries()) {
      const col = cg.children[i];
      if (col instanceof HTMLElement) col.style.width = Math.round(wpx) + "px";
    }
  };
  const pct = (w: number | null): string => (w === null ? "" : Math.round(w) + "%");

  const applyTable = (t: HTMLTableElement, st: StyleState): void => {
    applyAlign(t, st.align);
    if (st.cols && st.cols.length > 0) {
      t.style.tableLayout = "fixed";
      t.style.width = Math.round(st.cols.reduce((a, c) => a + c, 0)) + "px";
      ensureColgroup(t, st.cols);
      return;
    }
    t.style.tableLayout = "";
    t.style.width = pct(st.width);
    t.querySelector("colgroup")?.remove();
  };

  /** Width-only, and applied to whatever sizingEl picked — see its comment. */
  const applyTexFig = (b: HTMLElement, st: StyleState): void => {
    const sz = sizingEl(b);
    sz.style.width = pct(st.width);
    const img = b.querySelector("img");
    if (img && img !== sz) img.style.width = st.width === null ? "" : "100%"; // fills its anchor
  };

  const applyImage = (b: HTMLElement, st: StyleState): void => {
    const img = b.querySelector("img");
    if (!img) return;
    applyAlign(img, st.align);
    img.style.width = pct(st.width);
  };

  const apply = (b: HTMLElement, st: StyleState): void => {
    if (isTable(b)) applyTable(b, st);
    else if (isTexFig(b)) applyTexFig(b, st);
    else applyImage(b, st);
  };

  // ---- writeback (debounced, coalesced, never dropped) ----------------------
  //
  // One pending write per style id: repeat nudges overwrite the queued body
  // instead of stacking POSTs, and a second write for an id already in flight
  // waits for the first to land (the server does a read-modify-write on the
  // tree file, so overlapping writes would race). Anything still queued when
  // the page goes away is beaconed out, so a reload can never eat a change.

  interface PendingWrite {
    readonly tree: string;
    readonly id: string;
    readonly body: string;
    /** The source file the block comes from (its span's file), the key of the page editor's write queue. */
    readonly file: string | null;
  }

  const pending = new Map<string, PendingWrite>();
  const writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const inFlight = new Set<string>();
  let lastActivity = 0;

  const touch = (): void => { lastActivity = performance.now(); };

  // The dev server serves the forest under its `forest.toml url` path segment,
  // which it hands us as `__devSite` (falling back to forester's default).
  const site = (window as Window & { __devSite?: string }).__devSite ?? "notes";
  const treeOfPage = (): string => {
    const segments = location.pathname.split("/").filter(Boolean);
    // /<site>/<tree>/… — the tree id is the segment right after the base.
    return segments[0] === site ? segments[1] ?? "" : "";
  };

  const styleUrl = (w: PendingWrite): string =>
    "/__dev/style?tree=" + encodeURIComponent(w.tree) + "&id=" + encodeURIComponent(w.id);

  const send = (key: string): void => {
    const w = pending.get(key);
    if (!w) return;
    // Already writing this id — leave it queued; the in-flight settle re-arms it.
    if (inFlight.has(key)) return;
    pending.delete(key);
    inFlight.add(key);
    const settle = (): void => {
      inFlight.delete(key);
      if (pending.has(key)) send(key);
    };
    const write = (): Promise<void> => fetch(styleUrl(w), {
      method: "POST",
      headers: { "Content-Type": "text/plain", "X-Forester-Dev-Token": (window as Window & { __devToken?: string }).__devToken ?? "" },
      body: w.body,
      // A write that never settles would keep this key, and the page's live reload, held for good.
      signal: AbortSignal.timeout(15_000),
    })
      .then((r) => { if (!r.ok) { throw new Error("HTTP " + r.status); } return r.json() as Promise<{ action?: string; file?: string; edit?: { file: string; start: number; oldEnd: number; newEnd: number } | null }>; })
      .then((j) => {
        // The page's spans after the change move with it, so an edit made before the rebuild still lands where it should.
        if (j.edit) window.__sourceEdit?.shift?.(j.edit);
        toast("styled → " + (j.action ?? "ok") + (j.file ? " in " + j.file : ""));
      })
      .catch((error: unknown) => { toast("style write failed: " + (error instanceof Error ? error.message : String(error)), false); })
      .finally(settle);
    // In turn with the page editor's writes to the same file, when it is loaded.
    const enqueue = window.__sourceEdit?.enqueue;
    void (enqueue !== undefined && w.file !== null ? enqueue(w.file, write) : write());
  };

  const commit = (b: HTMLElement): void => {
    touch();
    // The block's OWN tree, not the page's: a transcluded block is styled by its
    // own tree's meta (the renderer resolves `style:` nearest-first up the
    // ancestor chain), so a meta written into the transcluding page sits below
    // that and is never read — the write lands, shows up in the HTML, and does
    // nothing. Writing to the owner also carries the style onto every page the
    // block appears on. `data-style-tree` is emitted next to `data-style-id`;
    // the page tree remains the fallback for a tree with no uri.
    const tree = b.dataset.styleTree || treeOfPage();
    const id = b.dataset.styleId;
    if (!tree || !id) {
      toast("can't tell which tree this block belongs to — style not saved", false);
      return;
    }
    const key = tree + "/" + id;
    const src = (b.closest<HTMLElement>("[data-src]") ?? b.querySelector<HTMLElement>("[data-src]"))?.dataset.src;
    const file = src === undefined ? null : src.slice(0, src.lastIndexOf(":"));
    pending.set(key, { tree, id, body: serialize(stateOf(b)), file });
    clearTimeout(writeTimers.get(key));
    writeTimers.set(key, setTimeout(() => { writeTimers.delete(key); send(key); }, COMMIT_DEBOUNCE));
  };

  /** Push every queued write out now, synchronously — for pagehide/unload. */
  const flush = (): void => {
    for (const t of writeTimers.values()) clearTimeout(t);
    writeTimers.clear();
    for (const [key, w] of pending) {
      // sendBeacon survives unload where fetch does not; the server reads the
      // raw body and ignores the content type it stamps on.
      if (!navigator.sendBeacon(styleUrl(w), w.body)) send(key);
    }
    pending.clear();
  };

  // ---- overlay (toolbar + handles) ------------------------------------------
  let active: HTMLElement | null = null;
  let overlay: Overlay | null = null;
  let dragging = false;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const px = (n: number): string => Math.round(n) + "px";

  // The overlay lives only while its block is on screen. `onScreen` is kept
  // current by an IntersectionObserver on the active block; leaving the viewport
  // removes the overlay at once, whatever HIDE_GRACE says, because `reposition`
  // clamps the toolbar to the viewport and would otherwise pin it to the top
  // edge for a block that is no longer there. A drag in progress is the one
  // exception (it may autoscroll the block out): it ends the overlay when it
  // ends, via `settleVisibility`.
  let onScreen = true;
  let visibility: IntersectionObserver | undefined;
  const clearOverlay = (): void => {
    visibility?.disconnect();
    visibility = undefined;
    overlay?.root.remove();
    overlay = null;
    active = null;
  };
  const settleVisibility = (): void => { if (!onScreen && !dragging) clearOverlay(); };
  const watchVisibility = (block: HTMLElement): void => {
    onScreen = true;
    visibility = new IntersectionObserver((entries) => {
      const last = entries.at(-1);
      if (!last) return;
      onScreen = last.isIntersecting;
      settleVisibility();
    });
    visibility.observe(block);
  };

  /**
   * Run a pointer drag to completion. Listeners live on `window`, not the 6px
   * handle, so the drag survives the pointer outrunning it (and works even if
   * setPointerCapture is unavailable). `pointercancel` / `lostpointercapture`
   * end the drag exactly like `pointerup` does — a cancelled drag must still
   * commit, or the resize the user just made is silently lost.
   */
  const beginDrag = (
    handle: HTMLElement,
    e: PointerEvent,
    onMove: (ev: PointerEvent) => void,
    onEnd: () => void,
  ): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    touch();
    try { handle.setPointerCapture(e.pointerId); } catch { /* synthetic / unsupported */ }
    let ended = false;
    const move = (ev: PointerEvent): void => { touch(); onMove(ev); };
    const end = (): void => {
      if (ended) return;
      ended = true;
      dragging = false;
      try { handle.releasePointerCapture(e.pointerId); } catch { /* already released */ }
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      handle.removeEventListener("lostpointercapture", end);
      onEnd();
      settleVisibility();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
  };

  const mkBtn = (html: string, title: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button"; b.innerHTML = html; b.title = title;
    b.className = "dev-style-btn";
    return b;
  };

  // Half of .dev-style-handle's 9px width: the drawn hairline sits at the
  // element's centre, so the element is offset to put that centre on the edge.
  const HANDLE_INSET = 4;

  /**
   * The horizontal extent of `el` that is actually visible. A table wider than
   * the content column scrolls inside its `.table-scroll` box, so the parts
   * outside the box are clipped; handles placed from the table's full rect
   * would otherwise be drawn past the article, over the TOC.
   */
  const visibleSpan = (el: HTMLElement): { left: number; right: number } => {
    const r = el.getBoundingClientRect();
    const box = el.closest(".table-scroll")?.getBoundingClientRect();
    return box ? { left: Math.max(r.left, box.left), right: Math.min(r.right, box.right) } : { left: r.left, right: r.right };
  };

  /** Place a vertical handle on edge `x`, or hide it while that edge is scrolled out of view. */
  const placeEdge = (el: HTMLElement, x: number, top: number, height: number, span: { left: number; right: number }): void => {
    const visible = x >= span.left - 1 && x <= span.right + 1;
    el.style.display = visible ? "" : "none";
    if (!visible) return;
    el.style.left = px(x - HANDLE_INSET);
    el.style.top = px(top);
    el.style.height = px(height);
  };

  const positionColHandle = (h: ColHandle): void => {
    if (!active) return;
    const ar = active.getBoundingClientRect();
    placeEdge(h.el, h.cell.getBoundingClientRect().right, ar.top, ar.height, visibleSpan(active));
  };

  const reposition = (): void => {
    if (!active || !overlay) return;
    const r = active.getBoundingClientRect();
    const span = visibleSpan(active);
    // toolbar: centered above the visible part of the block, clamped on-screen
    const bar = overlay.bar;
    const bx = span.left + (span.right - span.left - bar.offsetWidth) / 2;
    bar.style.left = px(Math.max(4, Math.min(bx, window.innerWidth - bar.offsetWidth - 4)));
    bar.style.top = px(Math.max(4, r.top - bar.offsetHeight - 8));
    // width edge handle: always the right edge (resize is side-agnostic)
    const sr = sizingEl(active).getBoundingClientRect();
    placeEdge(overlay.edge, sr.right, sr.top, sr.height, span);
    for (const handle of overlay.cols) positionColHandle(handle);
  };

  const headerCells = (table: HTMLTableElement): HTMLElement[] => {
    const tr = table.querySelector("tr");
    if (!tr) return [];
    return [...tr.children].filter(
      (c): c is HTMLElement => c instanceof HTMLElement && (c.tagName === "TH" || c.tagName === "TD"),
    );
  };

  const decorate = (block: HTMLElement): void => {
    clearTimeout(hideTimer);
    touch();
    if (active === block) return;
    clearOverlay();
    active = block;
    const st = stateOf(block);

    const root = document.createElement("div");
    root.style.cssText = `position:fixed;inset:0;z-index:${Z_OVERLAY};pointer-events:none;`;

    // toolbar ------------------------------------------------------------------
    const bar = document.createElement("div");
    bar.className = "dev-style-bar";
    const bL = mkBtn(SVG_LEFT, "Align left");
    const bC = mkBtn(SVG_CENTER, "Center");
    const bR = mkBtn(SVG_RIGHT, "Align right");
    const markAlign = (): void => {
      for (const [a, btn] of ([["left", bL], ["center", bC], ["right", bR]] as const)) {
        btn.setAttribute("aria-pressed", st.align === a ? "true" : "false");
      }
    };
    const widthInput = document.createElement("input");
    widthInput.type = "number"; widthInput.min = "10"; widthInput.max = "100"; widthInput.title = "width %";
    widthInput.value = st.width === null ? "" : String(Math.round(st.width));
    widthInput.className = "dev-style-width";
    const setAlign = (a: Align): void => { st.align = a; apply(block, st); reposition(); commit(block); markAlign(); };
    bL.addEventListener('click', () => setAlign("left"));
    bC.addEventListener('click', () => setAlign("center"));
    bR.addEventListener('click', () => setAlign("right"));
    widthInput.addEventListener('input', () => {
      const v = Number.parseFloat(widthInput.value);
      st.width = Number.isNaN(v) ? null : Math.max(MIN_WIDTH, Math.min(100, v));
      if (isTable(block) && st.cols) st.cols = null; // width mode clears explicit cols
      apply(block, st); reposition(); commit(block);
    });
    const reset = mkBtn("✕", "Reset");
    reset.addEventListener('click', () => {
      const cleared: StyleState = { align: null, width: null, cols: null };
      stateMap.set(block, cleared);
      block.style.cssText = "";
      block.querySelector("colgroup")?.remove();
      for (const el of [sizingEl(block), block.querySelector("img")]) {
        if (el instanceof HTMLElement && el !== block) el.style.cssText = "";
      }
      commit(block);
      clearOverlay();
    });
    // A LaTeX figure keeps its CSS centering — width is the only knob.
    if (!isTexFig(block)) bar.append(bL, bC, bR);
    bar.append(widthInput, reset);
    markAlign();
    root.append(bar);

    // width edge handle --------------------------------------------------------
    const edge = document.createElement("div");
    edge.className = "dev-style-handle dev-style-handle--width";
    edge.addEventListener("pointerdown", (e: PointerEvent) => {
      const sz = sizingEl(block);
      const container = (isTable(block) ? block.parentElement ?? block : block).getBoundingClientRect();
      const startX = e.clientX;
      const startWpx = sz.getBoundingClientRect().width;
      // A centered block grows from both sides, so its right edge moves half as
      // fast as the width — double the delta so the right-edge handle tracks.
      const factor = st.align === "left" || st.align === "right" ? 1 : 2;
      beginDrag(edge, e, (ev) => {
        const wpx = startWpx + (ev.clientX - startX) * factor;
        const pct = Math.max(MIN_WIDTH, Math.min(100, Math.round((wpx / container.width) * 100)));
        st.width = pct; if (isTable(block)) st.cols = null;
        widthInput.value = String(pct); apply(block, st); reposition();
      }, () => { commit(block); });
    });
    root.append(edge);

    // per-column handles (tables, Notion-grow) ---------------------------------
    const cols: ColHandle[] = [];
    if (isTable(block)) {
      const cells = headerCells(block);
      for (const [i, cell] of cells.slice(0, -1).entries()) {
        const el = document.createElement("div");
        el.className = "dev-style-handle dev-style-handle--col";
        el.addEventListener("pointerdown", (e: PointerEvent) => {
          if (!st.cols) st.cols = cells.map((c) => c.getBoundingClientRect().width);
          const colsArr = st.cols;
          const startX = e.clientX;
          const startW = colsArr[i] ?? MIN_COL;
          // Centered tables re-center as they grow, so the dragged boundary moves
          // half as fast as the column — double the delta to track it.
          const factor = st.align === "left" || st.align === "right" ? 1 : 2;
          beginDrag(el, e, (ev) => {
            colsArr[i] = Math.max(MIN_COL, startW + (ev.clientX - startX) * factor);
            apply(block, st); reposition();
          }, () => { commit(block); });
        });
        root.append(el);
        cols.push({ el, cell });
      }
    }

    document.body.append(root);
    overlay = { root, bar, edge, widthInput, cols };
    reposition();
    watchVisibility(block);
  };

  /** True while the overlay owns the caret (typing a width) — never yank it. */
  const overlayHasFocus = (): boolean => {
    const el = document.activeElement;
    return overlay !== null && el instanceof Element && overlay.root.contains(el);
  };

  const scheduleHide = (): void => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (!dragging && !overlayHasFocus()) clearOverlay(); }, HIDE_GRACE);
  };

  document.addEventListener("pointerover", (e: PointerEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const block = target?.closest(SELECTOR);
    if (block instanceof HTMLElement) { decorate(block); return; }
    if (overlay && target && (target === overlay.root || overlay.root.contains(target))) { clearTimeout(hideTimer); return; }
    if (active) scheduleHide();
  });
  window.addEventListener("scroll", () => { if (!dragging) reposition(); }, true);
  window.addEventListener("resize", () => { if (!dragging) reposition(); });

  // Escape dismisses the overlay immediately, instead of waiting out HIDE_GRACE
  // after the pointer leaves. A drag in progress is left alone — escaping mid-drag
  // would strand the block at a half-applied size with nothing committed. If the
  // width field has focus we blur first, so the keypress that leaves the input and
  // the one that closes the toolbar aren't the same one.
  document.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key !== "Escape" || dragging || !active) return;
    if (overlayHasFocus()) {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      return;
    }
    clearTimeout(hideTimer);
    clearOverlay();
  });

  // A style write triggers a rebuild, whose reload would land mid-adjustment.
  // The dev script polls this before reloading and waits until we say we're
  // done; `flush` is its escape hatch (and ours, on unload).
  // Typing a width holds the page; a toolbar button that keeps the focus after a click does not, or the
  // page would wait on a pointer resting over the toolbar until the dev script's one-minute cap.
  const typingWidth = (): boolean => overlay !== null && document.activeElement === overlay.widthInput;
  const busy = (): boolean =>
    dragging
    || typingWidth()
    || pending.size > 0
    || writeTimers.size > 0
    || inFlight.size > 0
    || (lastActivity !== 0 && performance.now() - lastActivity < IDLE_GRACE);

  (window as Window & { __styleUi?: { busy: () => boolean; flush: () => void; notify: (m: string) => void } })
    .__styleUi = { busy, flush, notify: (m: string) => { toast(m); } };

  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
})();
