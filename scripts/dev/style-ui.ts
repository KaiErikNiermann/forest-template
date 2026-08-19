/*
 * Dev-only visual styling for tables & figures (strict TypeScript).
 *
 * Served — type-stripped by esbuild — at /__dev/style-ui.js by the dev server
 * (server.ts), injected only on localhost; never part of the published output.
 * Decorates each
 *   figure.embed-image[data-style-id]   and   table.data-table[data-style-id]
 * on hover with a small toolbar (align L/C/R + width %) and drag handles (a
 * side-agnostic right-edge width handle, and per-column handles on tables —
 * Notion-grow). Live preview applies inline styles; on commit it POSTs the
 * serialized style to /__dev/style, which appends/replaces the
 * `\meta{style:<id>}{…}` frontmatter line. No body markup is touched.
 *
 * That write triggers a rebuild, and the rebuild broadcasts a reload — so this
 * module also owns the timing that keeps the reload from landing mid-edit: it
 * coalesces writes per style id, publishes `window.__styleUi.busy()` for the
 * dev script to poll before reloading, and beacons anything still queued on
 * pagehide so no adjustment is ever lost.
 *
 * Typechecked via scripts/dev/tsconfig.json (DOM lib); excluded from the Node
 * program in the root tsconfig.
 */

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
  if (!(location.hostname === "localhost" || location.hostname === "127.0.0.1")) return;
  const win = window as Window & { __styleUiLoaded?: boolean };
  if (win.__styleUiLoaded) return;
  win.__styleUiLoaded = true;

  const SELECTOR = "figure.embed-image[data-style-id], table.data-table[data-style-id]";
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
   * The drag handles are deliberately NOT tokenised: their blue/purple is
   * functional (blue = overall width, purple = a column boundary), not
   * decorative, and it has to stay legible against arbitrary table content in
   * both themes. They keep their inline colours.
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
  width: 46px; height: 22px; padding: 0 4px;
  border: 1px solid var(--code-border-color, rgba(12,23,64,.12));
  border-radius: 4px;
  font: 12px ui-monospace, monospace;
  background: var(--surface-color, rgba(0,100,100,.04));
  color: var(--text-color, #1b1b21);
}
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
  const alignSvg = (lines: string): string =>
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + lines + "</svg>";
  const SVG_LEFT = alignSvg('<line x1="21" y1="6" x2="3" y2="6"/><line x1="15" y1="12" x2="3" y2="12"/><line x1="17" y1="18" x2="3" y2="18"/>');
  const SVG_CENTER = alignSvg('<line x1="21" y1="6" x2="3" y2="6"/><line x1="17" y1="12" x2="7" y2="12"/><line x1="19" y1="18" x2="5" y2="18"/>');
  const SVG_RIGHT = alignSvg('<line x1="21" y1="6" x2="3" y2="6"/><line x1="21" y1="12" x2="9" y2="12"/><line x1="21" y1="18" x2="7" y2="18"/>');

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
  const sizingEl = (b: HTMLElement): HTMLElement => (isTable(b) ? b : b.querySelector("img") ?? b);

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
  const apply = (b: HTMLElement, st: StyleState): void => {
    if (isTable(b)) {
      applyAlign(b, st.align);
      if (st.cols && st.cols.length > 0) {
        b.style.tableLayout = "fixed";
        b.style.width = Math.round(st.cols.reduce((a, c) => a + c, 0)) + "px";
        ensureColgroup(b, st.cols);
      } else {
        b.style.tableLayout = "";
        b.style.width = st.width === null ? "" : Math.round(st.width) + "%";
        b.querySelector("colgroup")?.remove();
      }
    } else {
      const img = b.querySelector("img");
      if (img) {
        applyAlign(img, st.align);
        img.style.width = st.width === null ? "" : Math.round(st.width) + "%";
      }
    }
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
  }

  const pending = new Map<string, PendingWrite>();
  const writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const inFlight = new Set<string>();
  let lastActivity = 0;

  const touch = (): void => { lastActivity = Date.now(); };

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
    void fetch(styleUrl(w), {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: w.body,
    })
      .then((r) => { if (!r.ok) { throw new Error("HTTP " + r.status); } return r.json() as Promise<{ action?: string; file?: string }>; })
      .then((j) => { toast("styled → " + (j.action ?? "ok") + (j.file ? " in " + j.file : "")); })
      .catch((error: unknown) => { toast("style write failed: " + (error instanceof Error ? error.message : String(error)), false); })
      .finally(settle);
  };

  const commit = (b: HTMLElement): void => {
    touch();
    const tree = treeOfPage();
    const id = b.dataset.styleId;
    if (!tree || !id) {
      toast("can't tell which tree this page is — style not saved", false);
      return;
    }
    const key = tree + "/" + id;
    pending.set(key, { tree, id, body: serialize(stateOf(b)) });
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
  const clearOverlay = (): void => { overlay?.root.remove(); overlay = null; active = null; };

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

  const positionColHandle = (h: ColHandle): void => {
    if (!active) return;
    const cr = h.cell.getBoundingClientRect();
    h.el.style.left = px(cr.right - 3);
    h.el.style.top = px(cr.top);
    h.el.style.height = px(active.getBoundingClientRect().height);
  };

  const reposition = (): void => {
    if (!active || !overlay) return;
    const r = active.getBoundingClientRect();
    // toolbar: centered above the block, clamped on-screen, clear of the handles
    const bar = overlay.bar;
    const bx = r.left + (r.width - bar.offsetWidth) / 2;
    bar.style.left = px(Math.max(4, Math.min(bx, window.innerWidth - bar.offsetWidth - 4)));
    bar.style.top = px(Math.max(4, r.top - bar.offsetHeight - 8));
    // width edge handle: always the right edge (resize is side-agnostic)
    const sr = sizingEl(active).getBoundingClientRect();
    overlay.edge.style.left = px(sr.right - 3);
    overlay.edge.style.top = px(sr.top);
    overlay.edge.style.height = px(sr.height);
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
      const img = block.querySelector("img");
      if (img) img.style.width = "";
      commit(block);
      clearOverlay();
    });
    bar.append(bL, bC, bR, widthInput, reset);
    markAlign();
    root.append(bar);

    // width edge handle --------------------------------------------------------
    const edge = document.createElement("div");
    edge.style.cssText =
      "position:fixed;width:6px;cursor:ew-resize;pointer-events:auto;" +
      "background:transparent;border-right:2px solid rgba(59,130,246,.55);";
    edge.addEventListener('mouseenter', () => { edge.style.borderRightColor = "rgba(59,130,246,.95)"; });
    edge.addEventListener('mouseleave', () => { edge.style.borderRightColor = "rgba(59,130,246,.55)"; });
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
        el.style.cssText =
          "position:fixed;width:7px;margin-left:-3px;cursor:col-resize;pointer-events:auto;" +
          "border-right:2px solid rgba(168,85,247,.5);";
        el.addEventListener('mouseenter', () => { el.style.borderRightColor = "rgba(168,85,247,.95)"; });
        el.addEventListener('mouseleave', () => { el.style.borderRightColor = "rgba(168,85,247,.5)"; });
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
  const busy = (): boolean =>
    dragging
    || overlayHasFocus()
    || pending.size > 0
    || writeTimers.size > 0
    || inFlight.size > 0
    || (lastActivity !== 0 && Date.now() - lastActivity < IDLE_GRACE);

  (window as Window & { __styleUi?: { busy: () => boolean; flush: () => void; notify: (m: string) => void } })
    .__styleUi = { busy, flush, notify: (m: string) => { toast(m); } };

  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
})();
