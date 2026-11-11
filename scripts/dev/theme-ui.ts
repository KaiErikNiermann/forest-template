/*
 * Dev-only theme toolbar (strict TypeScript).
 *
 * Served — type-stripped by esbuild — at /__dev/theme-ui.js by the dev server
 * (server.ts), injected only on localhost; never part of the published output.
 * A button in the page's own top-right control cluster (`.page-controls`, next
 * to the theme toggle) that drops a panel of whole-page theme options. Today
 * that is one option (content alignment); the point of the `OPTIONS` table below
 * is that the second one is a literal, not new code.
 *
 * It joins the site's cluster rather than floating in a corner of its own: a
 * dev-only control that looks like page chrome reads as part of the page, and
 * one fewer free-floating pill is one fewer thing to misread as published UI.
 * `.page-control` is reused verbatim, so the button inherits the theme's size,
 * border, hover and focus treatment for free.
 *
 * Each option is "an attribute on <html> plus a localStorage key". Nothing is
 * written back to the forest — unlike the table/figure styling UI (style-ui.ts),
 * these are viewing preferences, not source data, so there is no writeback, no
 * rebuild, and no reload to coordinate with.
 *
 * The layout CSS below is written against `:root[data-layout=…]` so that if a
 * mode graduates from experiment to default it can move into theme/style.css
 * verbatim (its carrier attribute would then want seeding in the anti-FOUC head
 * bootstrap, scripts/build/render/shell.ts, the way data-theme already is).
 *
 * Typechecked via scripts/dev/tsconfig.json (DOM lib); excluded from the Node
 * program in the root tsconfig.
 */

interface ThemeOptionValue {
  readonly value: string;
  readonly label: string;
  readonly icon: string; // inline SVG markup
}

interface ThemeOption {
  readonly key: string; // localStorage suffix: "layout" -> "forester-layout"
  readonly attr: string; // attribute set on <html>: "data-layout"
  readonly label: string; // row label in the panel
  readonly values: readonly ThemeOptionValue[];
  readonly fallback: string; // the value that reproduces today's look
}

(() => {
  "use strict";
  if (!(location.hostname === "localhost" || location.hostname === "127.0.0.1")) return;
  const win = window as Window & { __themeUiLoaded?: boolean };
  if (win.__themeUiLoaded) return;
  win.__themeUiLoaded = true;

  const KEY_PREFIX = "forester-"; // matches the theme toggle's `forester-theme`
  const PANEL_KEY = "forester-dev-panel"; // "open" | "closed"

  // ---- icons (lucide-style, 14px, currentColor) ------------------------------
  const icon = (body: string): string =>
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + body + "</svg>";
  const ICON_LEFT = icon('<line x1="21" y1="6" x2="3" y2="6"/><line x1="15" y1="12" x2="3" y2="12"/><line x1="17" y1="18" x2="3" y2="18"/>');
  const ICON_CENTER = icon('<line x1="21" y1="6" x2="3" y2="6"/><line x1="17" y1="12" x2="7" y2="12"/><line x1="19" y1="18" x2="5" y2="18"/>');
  const ICON_SLIDERS = icon('<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>');

  // ---- the registry ----------------------------------------------------------
  //
  // Add an option by appending here: give it a key, an attribute, its values, and
  // the fallback that reproduces the current look. Then write the CSS for the
  // non-fallback values in LAYOUT_CSS below. No rendering code to touch.

  const OPTIONS: readonly ThemeOption[] = [
    {
      key: "layout",
      attr: "data-layout",
      label: "Alignment",
      fallback: "left",
      values: [
        { value: "left", label: "Left", icon: ICON_LEFT },
        { value: "centered", label: "Centered", icon: ICON_CENTER },
      ],
    },
  ];

  /*
   * Only the non-default values need rules — `data-layout="left"` deliberately
   * emits nothing, so Left is byte-for-byte today's stylesheet.
   *
   * Centered puts the CONTENT COLUMN dead-centre (not the content+TOC cluster),
   * with the TOC hanging into the right margin.
   */
  const LAYOUT_CSS = `
@media only screen and (min-width: 1000px) {
  /* The 2em left offset becomes the grid's business, not the body's. */
  :root[data-layout="centered"] body { margin-left: 0; margin-right: 0; }

  /* Track 1 is the left gutter, 2 the content column, 3 the TOC. Both gutters
     are 1fr, but track 3's implicit \`auto\` minimum is the TOC's min-content
     width — so when the viewport can't afford a symmetric gutter the TOC keeps
     its space and the article slides left, rather than being clipped by the
     body's overflow-x: clip. */
  :root[data-layout="centered"] #grid-wrapper {
    grid-template-columns: minmax(2em, 1fr) var(--article-column-w, 90ex) 1fr;
  }

  /* What gets centred is the 90ex TRACK, not the article box inside it — the
     article keeps the base rule's margin-right:auto and stays flush with the
     track's left edge. That distinction matters at the 1080px margin-comments
     breakpoint, where the article width switches between 89ex (prose+gap+rail)
     and 90ex: centring the box would split that 8px across both edges and make
     the whole column visibly lurch sideways as you resize past it (at ~1095px
     of window, once a scrollbar is eating 15px). Anchoring to the track keeps
     the left edge fixed, so only the right edge moves — exactly as it does in
     left-aligned mode. The cost is that a margin-comment article sits 4px left
     of true centre, which is imperceptible. */
  :root[data-layout="centered"] #grid-wrapper > article { grid-column: 2; }
  :root[data-layout="centered"] #grid-wrapper > nav { grid-column: 3; }

  /* Keep the «Home header flush with the article's left edge. */
  :root[data-layout="centered"] body > header {
    margin-left: max(2em, calc(50% - var(--article-column-w, 90ex) / 2));
  }
}
`;

  /*
   * Toolbar chrome. Unlike style-ui.ts (which paints itself with fixed dark
   * inline styles), this panel is a *theme* control sitting in the page, so it
   * follows the page: every colour is one of the site's own :root tokens, which
   * theme/style.css already re-points under :root[data-theme='dark']. That makes
   * the switch instantaneous and JS-free. Icons use stroke="currentColor", so
   * they follow along too.
   */
  const CHROME_CSS = `
/* The panel hangs under the control cluster (top 1rem + a 2.5rem control + the
   cluster's own 0.5rem gap), right-aligned with it. It outranks .page-controls
   (z-index 20) and the theme's hover popovers (30): a menu the user just opened
   is the thing they are looking at. */
#__dev-theme-ui-root {
  position: fixed; top: calc(1rem + 2.5rem + 0.5rem); right: 1rem; z-index: 99999;
  display: none; flex-direction: column; gap: 8px;
  padding: 9px 11px 10px;
  border: 1px solid var(--code-border-color, rgba(12,23,64,.12));
  border-radius: 7px;
  background: var(--bg-color, #fff);
  color: var(--text-color, #1b1b21);
  box-shadow: 0 6px 18px var(--code-shadow-color, rgba(10,22,60,.18));
  font-family: system-ui, sans-serif;
}
#__dev-theme-ui-root[data-open="true"] { display: flex; }
/* Names the surface, so an option row is never mistaken for published chrome. */
#__dev-theme-ui-root .dev-head {
  font-size: 9px; letter-spacing: .09em; text-transform: uppercase;
  color: var(--muted-color, #555);
}
#__dev-theme-ui-root .dev-row { display: flex; align-items: center; gap: 8px; }
#__dev-theme-ui-root .dev-row-label {
  min-width: 64px; font-size: 11px;
  color: var(--muted-color, #555);
}
#__dev-theme-ui-root .dev-group { display: flex; gap: 4px; }
#__dev-theme-ui-root button {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  min-width: 24px; height: 24px; padding: 0 8px;
  border: 1px solid var(--code-border-color, rgba(12,23,64,.12));
  border-radius: 4px; cursor: pointer; white-space: nowrap;
  font: 12px system-ui, sans-serif;
  background: var(--surface-color, rgba(0,100,100,.04));
  color: var(--text-color, #1b1b21);
}
#__dev-theme-ui-root button:hover { background: var(--surface-hover, rgba(0,100,255,.06)); }
#__dev-theme-ui-root button:focus-visible {
  outline: 2px solid var(--link-color, #174d8b); outline-offset: 2px;
}
/* Selected value: aria-pressed is the state, CSS is the paint (same split the
   theme uses for its own .comments-toggle). */
#__dev-theme-ui-root button[aria-pressed="true"] {
  background: var(--link-color, #174d8b);
  border-color: var(--link-color, #174d8b);
  color: var(--bg-color, #fff);
}
/* The trigger is a .page-control, so it needs no box of its own — only a way to
   say "the panel below is mine", borrowing the theme's dashed hover language. */
.page-control.dev-toggle[aria-expanded="true"] {
  border: 1px dashed var(--link-color);
  color: var(--link-color);
}
`;

  // ---- persistence -----------------------------------------------------------
  //
  // Every read/write is try/caught: localStorage throws outright in a few privacy
  // configurations, and a dev toolbar must never be the thing that breaks a page.

  const readRaw = (key: string): string | null => {
    try { return localStorage.getItem(key); } catch { return null; }
  };
  const writeRaw = (key: string, value: string): void => {
    try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
  };

  /** The stored value if it's still one this option offers, else the fallback. */
  const currentValue = (o: ThemeOption): string => {
    const stored = readRaw(KEY_PREFIX + o.key);
    return stored !== null && o.values.some((v) => v.value === stored) ? stored : o.fallback;
  };

  const applyOption = (o: ThemeOption, value: string): void => {
    document.documentElement.setAttribute(o.attr, value);
    writeRaw(KEY_PREFIX + o.key, value);
  };

  // Apply before any chrome exists, so a reload restores the layout immediately
  // rather than flashing the default while the panel builds.
  for (const o of OPTIONS) document.documentElement.setAttribute(o.attr, currentValue(o));

  const styleEl = document.createElement("style");
  styleEl.id = "__dev-theme-ui";
  styleEl.textContent = LAYOUT_CSS + CHROME_CSS;
  document.head.append(styleEl);

  // ---- chrome ----------------------------------------------------------------

  const mkBtn = (html: string, title: string, cls: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button"; b.innerHTML = html; b.title = title; b.className = cls;
    return b;
  };

  const panel = document.createElement("div");
  panel.id = "__dev-theme-ui-root";
  const head = document.createElement("span");
  head.className = "dev-head";
  head.textContent = "dev";
  panel.append(head);

  /** One labelled segmented control; selected state is aria-pressed, painted by CSS. */
  const renderRow = (o: ThemeOption): HTMLDivElement => {
    const row = document.createElement("div");
    row.className = "dev-row";

    const label = document.createElement("span");
    label.className = "dev-row-label";
    label.textContent = o.label;

    const group = document.createElement("div");
    group.className = "dev-group";

    const buttons = o.values.map((v) => {
      const b = mkBtn(v.icon + "<span>" + v.label + "</span>", o.label + ": " + v.label, "dev-value");
      group.append(b);
      return { value: v.value, el: b };
    });
    const mark = (selected: string): void => {
      for (const b of buttons) b.el.setAttribute("aria-pressed", b.value === selected ? "true" : "false");
    };
    for (const b of buttons) {
      b.el.addEventListener("click", () => { applyOption(o, b.value); mark(b.value); });
    }
    mark(currentValue(o));

    row.append(label, group);
    return row;
  };

  for (const o of OPTIONS) panel.append(renderRow(o));

  // The trigger joins the page's own cluster, wrapped in `.page-control__icon`
  // so the theme's own 18px icon sizing applies. Every rendered page ships a
  // `.page-controls` (shell.ts), but a stray page without one still gets a
  // usable button rather than an invisible one: an empty cluster of our own
  // lands in the same corner, styled by the same theme rule.
  const toggle = mkBtn(
    '<span class="page-control__icon" aria-hidden="true">' + ICON_SLIDERS + "</span>",
    "Dev options",
    "page-control dev-toggle",
  );
  let cluster = document.querySelector(".page-controls");
  if (!cluster) {
    cluster = document.createElement("div");
    cluster.className = "page-controls";
    document.body.append(cluster);
  }
  cluster.append(toggle);

  // Open/closed is persisted so a live-reload (which the styling UI triggers on
  // every write) doesn't collapse the panel out from under an experiment.
  const setOpen = (open: boolean): void => {
    panel.dataset.open = open ? "true" : "false";
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    writeRaw(PANEL_KEY, open ? "open" : "closed");
  };
  setOpen(readRaw(PANEL_KEY) === "open");
  toggle.addEventListener("click", () => { setOpen(panel.dataset.open !== "true"); });

  // Escape collapses the panel, so dismissing it doesn't mean hunting for the
  // button again. Focus moves back to the toggle when the panel owned it, or the
  // browser would drop the caret to the top of the document.
  document.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key !== "Escape" || panel.dataset.open !== "true") return;
    const focused = document.activeElement;
    setOpen(false);
    if (focused instanceof Element && panel.contains(focused)) toggle.focus();
  });

  // A menu anchored in page chrome is expected to close when you go back to the
  // page. `pointerdown` rather than `click` so it closes on the press that
  // starts a text selection or a figure drag, not only on a completed click.
  document.addEventListener("pointerdown", (e: PointerEvent) => {
    if (panel.dataset.open !== "true") return;
    const t = e.target;
    if (t instanceof Node && (panel.contains(t) || toggle.contains(t))) return;
    setOpen(false);
  });

  document.body.append(panel);
})();
