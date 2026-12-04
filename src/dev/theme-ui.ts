/*
 * Dev-only theme toolbar (strict TypeScript).
 *
 * Served — type-stripped by esbuild — at /__dev/theme-ui.js by the dev server
 * (server.ts), injected only for a trusted peer (server.ts isTrustedPeer) as a blocking <head> script, so the
 * stored options are applied before first paint; never part of the published
 * output.
 * A button in the page's own top-right control cluster (`.page-controls`, next
 * to the theme toggle) that drops a panel of dev options: content alignment
 * (`OPTIONS`, attributes on <html>) and the flow board's edge-drop delay
 * (`RANGES`, a slider). Adding another is a literal in one of those tables,
 * not new code. The text size (`FONT_SIZE`) has a row of its own: presets plus
 * a number in px or pt.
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
 * bootstrap, src/build/render/shell.ts, the way data-theme already is).
 *
 * Typechecked via src/dev/tsconfig.json (DOM lib); excluded from the Node
 * program in the root tsconfig.
 */

import { glyph, lucide, type GlyphName } from "./icons";
import { bindingOf, bindings, HOTKEYS, HOTKEYS_CHANGED, setBinding, type HotkeyInfo } from "./hotkeys";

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
  /** Where the option does anything (a media query); its row is hidden elsewhere. */
  readonly media?: string;
}

/**
 * An on/off option: one button showing the state (an eye when on, a struck eye when off), stored as the
 * same attribute and key as any other option, so the values it holds are the two named here.
 */
interface ThemeToggle {
  readonly key: string;
  readonly attr: string;
  readonly label: string;
  readonly onValue: string;
  readonly offValue: string; // also the fallback: a toggle starts off
}

/** A number setting with a slider: stored in localStorage, read by the page that uses it. */
interface RangeOption {
  readonly key: string; // full localStorage key
  readonly label: string;
  readonly hint: string; // tooltip: what the number does
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly fallback: number;
  readonly format: (value: number) => string;
}

(() => {
  "use strict";
  // Only the dev server serves this module, and only to a trusted peer (server.ts isTrustedPeer).
  const win = window as Window & { __themeUiLoaded?: boolean };
  if (win.__themeUiLoaded) return;
  win.__themeUiLoaded = true;

  const KEY_PREFIX = "forester-"; // matches the theme toggle's `forester-theme`
  const PANEL_KEY = "forester-dev-panel"; // "open" | "closed"

  // ---- icons (Lucide, 18px, currentColor; src/dev/icons.ts) ---------------
  const icon = (body: string): string => lucide(body, 18);
  const ICON_LEFT = glyph("align-left", 18);
  const ICON_CENTER = glyph("align-center", 18);
  const ICON_BUILD_COMPACT = icon('<rect x="3" y="14" width="18" height="6" rx="3"/>');
  const ICON_BUILD_EXPANDED = icon('<line x1="9" y1="6" x2="21" y2="6"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="9" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>');
  // The outline itself, drawn in the colour each value gives it (EDIT_OUTLINE_CSS; the pressed button keeps its own ink).
  // Where the lift bar docks (source-edit/lift-dock.ts): the viewport with its right, bottom or left edge marked.
  const ICON_DOCK_RIGHT = icon('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>');
  const ICON_DOCK_BOTTOM = icon('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 15h18"/>');
  const ICON_DOCK_LEFT = icon('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>');
  // On/off options show one eye (on) or struck eye (off): ICON_ON / ICON_OFF.
  const ICON_ON = glyph("eye", 18);
  const ICON_OFF = glyph("eye-off", 18);
  const ICON_OUTLINE_GRAY = icon('<rect x="4" y="4" width="16" height="16" rx="2" class="dev-outline-gray"/>');
  const ICON_OUTLINE_BLUE = icon('<rect x="4" y="4" width="16" height="16" rx="2" class="dev-outline-blue"/>');
  const ICON_SLIDERS = icon('<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>');

  // ---- the registry ----------------------------------------------------------
  //
  // Add an option by appending here: give it a key, an attribute, its values, and
  // the fallback that reproduces the current look. Then write the CSS for the
  // non-fallback values in LAYOUT_CSS below. No rendering code to touch.

  const OPTIONS: readonly (ThemeOption | ThemeToggle)[] = [
    {
      key: "layout",
      attr: "data-layout",
      label: "Alignment",
      fallback: "left",
      // LAYOUT_CSS's centring only applies this wide; narrower, both values look the same.
      media: "(min-width: 1000px)",
      values: [
        { value: "left", label: "Left", icon: ICON_LEFT },
        { value: "centered", label: "Centered", icon: ICON_CENTER },
      ],
    },
    // How the bottom-right build badge starts on each page; clicking it still
    // switches. Read from the attribute by src/dev/build-status.ts.
    {
      key: "build-view",
      attr: "data-build-view",
      label: "Build",
      fallback: "compact",
      values: [
        { value: "compact", label: "One line", icon: ICON_BUILD_COMPACT },
        { value: "expanded", label: "Every stage", icon: ICON_BUILD_EXPANDED },
      ],
    },
    // The outline round the paragraph, list item or cell being typed into: EDIT_OUTLINE_CSS binds
    // --edit-outline, which source-edit/text.ts's .dev-text-editing reads (other editors may adopt it).
    {
      key: "edit-outline",
      attr: "data-edit-outline",
      label: "Editing outline",
      fallback: "gray",
      values: [
        { value: "gray", label: "Gray", icon: ICON_OUTLINE_GRAY },
        { value: "blue", label: "Blue", icon: ICON_OUTLINE_BLUE },
      ],
    },
    // Debugging aids from @appulsauce/page-replay, read by page-debug.ts (TASK-44.4): the performance overlay,
    // and a bar that records a session and copies it for a bug ticket.
    {
      key: "perf-hud",
      attr: "data-perf-hud",
      label: "Performance HUD",
      onValue: "on",
      offValue: "off",
    },
    {
      key: "recorder",
      attr: "data-recorder",
      label: "Recorder",
      onValue: "on",
      offValue: "off",
    },
    // Where the bar of a block lifted by touch docks by default (source-edit/lift-dock.ts reads data-lift-dock);
    // its grip moves it for the session.
    {
      key: "lift-dock",
      attr: "data-lift-dock",
      label: "Lift bar",
      fallback: "right",
      values: [
        { value: "right", label: "Right edge", icon: ICON_DOCK_RIGHT },
        { value: "bottom", label: "Bottom edge", icon: ICON_DOCK_BOTTOM },
        { value: "left", label: "Left edge", icon: ICON_DOCK_LEFT },
      ],
    },
  ];

  /*
   * Sliders. The flow board's edge-drop delay: how long a dragged edge must be
   * held still over empty canvas before it drops there and the tree palette
   * opens; 0 drops it on release instead. The key and the 1000 ms default are
   * read in theme/flow/Board.svelte (EDGE_DROP_KEY), the only reader.
   */
  const RANGES: readonly RangeOption[] = [
    {
      key: "forester-flow-edge-drop-ms",
      label: "Edge drop",
      hint: "How long to hold a dragged edge still before it drops and asks for a tree (0: drop on release)",
      min: 0,
      max: 3000,
      step: 100,
      fallback: 1000,
      format: (ms) => (ms === 0 ? "release" : `${(ms / 1000).toFixed(1)} s`),
    },
  ];

  /*
   * The editors' touch gestures (source-edit/taps.ts and lift.ts), listed in
   * place of the keys on a touch screen. Not rebindable: a list, in the order
   * a block is worked on.
   */
  const TOUCH: readonly { readonly action: string; readonly gesture: string; readonly icon: GlyphName }[] = [
    { action: "Follow a link, open a note", gesture: "Tap", icon: "pointer" },
    { action: "Edit text or a formula", gesture: "Double tap", icon: "pointer" },
    { action: "Lift a block to move it", gesture: "Hold", icon: "hand-grab" },
    { action: "Move the lifted block", gesture: "Swipe", icon: "move-vertical" },
    { action: "Put it down", gesture: "Tap outside", icon: "pointer" },
  ];
  /** Where each list shows: keys where there is a mouse (so likely a keyboard), touch where a finger can reach. */
  const KEYS_MEDIA = "(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)";
  const TOUCH_MEDIA = "(any-pointer: coarse)";

  /*
   * Text size: the body's font size, which every content size and the column
   * width are relative to (em), so the page scales as a whole. Medium is the
   * theme's own 12pt; nothing is set until a size is chosen.
   */
  const FONT_SIZE = {
    key: "forester-font-size",
    presets: [
      { value: "11pt", label: "Small", short: "S" },
      { value: "12pt", label: "Medium", short: "M" },
      { value: "14pt", label: "Large", short: "L" },
    ],
    units: { px: { min: 10, max: 40, step: 1 }, pt: { min: 8, max: 30, step: 0.5 } },
    fallback: "12pt",
  } as const;
  type FontUnit = keyof typeof FONT_SIZE.units;

  /*
   * The math typewriter face (\texttt in math, page and editors): the theme's
   * token is Inconsolata, as in the LaTeX figures; these rebind it to taste.
   * Stored like the other options; the default sets nothing.
   */
  const MATH_MONO = {
    key: "forester-math-mono",
    attr: "data-math-mono",
    fallback: "inconsolata",
    values: [
      { value: "inconsolata", label: "Inconsolata (as the figures)" },
      { value: "code", label: "The code font" },
      { value: "system", label: "System monospace" },
      { value: "katex", label: "KaTeX typewriter" },
    ],
  } as const;
  const EDIT_OUTLINE_CSS = `
:root[data-edit-outline="blue"] { --edit-outline: var(--link-color); }
.dev-value[aria-pressed="false"] .dev-outline-gray { stroke: var(--control-border); }
.dev-value[aria-pressed="false"] .dev-outline-blue { stroke: var(--link-color); }
`;
  const MATH_MONO_CSS = `
:root[data-math-mono="code"] { --math-mono-font: var(--code-font-stack); --math-mono-scale: 0.9; }
:root[data-math-mono="system"] { --math-mono-font: ui-monospace, monospace; --math-mono-scale: 0.9; }
:root[data-math-mono="katex"] { --math-mono-font: KaTeX_Typewriter, monospace; --math-mono-scale: 1; }
`;

  /** A stored size as a number and unit, if it is one this row offers. */
  const parseSize = (raw: string | null): { readonly n: number; readonly unit: FontUnit } | null => {
    const m = /^(\d+(?:\.\d+)?)(px|pt)$/.exec(raw ?? "");
    if (m === null) return null;
    const unit = m[2] as FontUnit;
    const n = Number(m[1]);
    const { min, max } = FONT_SIZE.units[unit];
    return n >= min && n <= max ? { n, unit } : null;
  };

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
    grid-template-columns: minmax(2em, 1fr) var(--article-column-w) 1fr;
  }

  /* What gets centred is the --article-column-w TRACK, not the article box inside it — the
     article keeps the base rule's margin-right:auto and stays flush with the
     track's left edge. That distinction matters at the 1080px margin-comments
     breakpoint, where the article width switches between 44.055em
     (prose+gap+rail) and 44.55em: centring the box would split that 8px across
     both edges and make the whole column visibly lurch sideways as you resize
     past it (at ~1095px of window, once a scrollbar is eating 15px). Anchoring to the track keeps
     the left edge fixed, so only the right edge moves — exactly as it does in
     left-aligned mode. The cost is that a margin-comment article sits 4px left
     of true centre, which is imperceptible. */
  :root[data-layout="centered"] #grid-wrapper > article { grid-column: 2; }
  :root[data-layout="centered"] #grid-wrapper > nav { grid-column: 3; }

  /* Keep the «Home header flush with the article's left edge. */
  :root[data-layout="centered"] body > header {
    margin-left: max(2em, calc(50% - var(--article-column-w) / 2));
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
  display: none;
  padding: 9px 11px 10px;
  border: 1px solid var(--code-border-color, rgba(12,23,64,.12));
  border-radius: 7px;
  background: var(--bg-color, #fff);
  color: var(--text-color, #1b1b21);
  box-shadow: 0 6px 18px var(--code-shadow-color, rgba(10,22,60,.18));
  font-family: system-ui, sans-serif;
}
/* Two columns shared by the option rows: the names (left-aligned) and the controls (right-aligned, so their right edges line up). A third, flexible column takes the width of the wider lists below, so a list's long names never push the options' controls away from their own names. */
#__dev-theme-ui-root[data-open="true"] { display: grid; }
/* Names take the longest name's width up to a cap and wrap beyond it (or when the screen is narrow); fit-content, not minmax, so spare width in the panel never widens the names column past its longest name. Controls never wrap. */
#__dev-theme-ui-root { --dev-names-max: 16rem; --dev-columns: fit-content(var(--dev-names-max)) max-content; grid-template-columns: var(--dev-columns) 1fr; }
#__dev-theme-ui-root, #__dev-theme-ui-root .dev-list:not([hidden]) { grid-auto-rows: max-content; gap: 8px 16px; }
/* Never past the screen: capped above the build badge, scrolling inside itself. */
#__dev-theme-ui-root {
  max-block-size: calc(100dvh - (1rem + 2.5rem + 0.5rem) - 3.5rem);
  max-inline-size: calc(100vw - 2rem);
  overflow-y: auto; overscroll-behavior: contain;
}
#__dev-theme-ui-root [hidden] { display: none; }
/* A group of rows (the keys, the touch gestures) has its own two columns, sized by its own names, so its rows line up with each other but not with the options above. */
#__dev-theme-ui-root .dev-list:not([hidden]) { display: grid; grid-template-columns: var(--dev-columns); grid-column: 1 / -1; }
#__dev-theme-ui-root .dev-head, #__dev-theme-ui-root .dev-section { grid-column: 1 / -1; }
/* Names the surface, so an option row is never mistaken for published chrome. */
#__dev-theme-ui-root .dev-head {
  font-size: 11px; letter-spacing: .09em; text-transform: uppercase;
  color: var(--muted-color, #555);
}
/* A row is a name and a controls cell: the cell holds whatever is operated, pushed to the column's right edge. */
#__dev-theme-ui-root .dev-row:not([hidden]) { display: grid; grid-template-columns: subgrid; grid-column: 1 / 3; align-items: center; }
/* The cap is also on the name itself: fit-content() only clamps the track, while the panel's own max-content width still counted a long name unwrapped, leaving empty space right of the keys. */
#__dev-theme-ui-root .dev-row-label { max-inline-size: var(--dev-names-max); font-size: 12px; color: var(--muted-color, #555); }
#__dev-theme-ui-root .dev-controls { display: flex; align-items: center; justify-content: flex-start; gap: 8px; }
#__dev-theme-ui-root .dev-group { display: flex; gap: 4px; }
/* Icon-only segments: the value's name is the aria-label and tooltip. */
#__dev-theme-ui-root button {
  display: inline-flex; align-items: center; justify-content: center;
  width: 32px; height: 32px; padding: 0;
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
#__dev-theme-ui-root svg { display: block; flex: none; }
/* The text size: a short number field and its unit, the height of the buttons. */
#__dev-theme-ui-root .dev-size, #__dev-theme-ui-root .dev-unit {
  height: 32px; box-sizing: border-box; padding: 0 6px;
  border: 1px solid var(--code-border-color, rgba(12,23,64,.12)); border-radius: 4px;
  font: 12px system-ui, sans-serif; font-variant-numeric: tabular-nums;
  background: var(--surface-color, rgba(0,100,100,.04)); color: var(--text-color, #1b1b21);
}
#__dev-theme-ui-root .dev-size { width: 56px; }
#__dev-theme-ui-root .dev-size:focus-visible, #__dev-theme-ui-root .dev-unit:focus-visible {
  outline: 2px solid var(--link-color, #174d8b); outline-offset: 2px;
}
/* The page editors' keys (../hotkeys.ts): a labelled group under a hairline, each key a button that records the next press. */
#__dev-theme-ui-root .dev-section {
  margin-block-start: 2px; padding-block-start: 8px;
  border-block-start: 1px solid var(--code-border-color, rgba(12,23,64,.12));
  font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted-color, #555);
}
#__dev-theme-ui-root button.dev-key {
  width: auto; min-width: 104px; padding: 0 8px; justify-content: flex-end;
  font: 12px ui-monospace, monospace;
}
/* A gesture where a key would be: the same box, not a button (nothing to rebind). */
#__dev-theme-ui-root .dev-gesture {
  display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px;
  min-width: 104px; height: 32px; box-sizing: border-box; padding: 0 8px; white-space: nowrap;
  border: 1px dashed var(--code-border-color, rgba(12,23,64,.12)); border-radius: 4px;
  font: 12px system-ui, sans-serif; color: var(--text-color, #1b1b21);
}
#__dev-theme-ui-root button.dev-key[data-recording] { border-color: var(--link-color, #174d8b); color: var(--link-color, #174d8b); }
/* The delay slider and its readout (tabular, so the row does not shift). */
#__dev-theme-ui-root input[type="range"] {
  width: 120px; margin: 0; accent-color: var(--link-color, #174d8b);
}
#__dev-theme-ui-root .dev-value-out {
  min-width: 48px; font: 12px system-ui, sans-serif;
  font-variant-numeric: tabular-nums; color: var(--text-color, #1b1b21);
}
/* The trigger is a .page-control. Hover tints it, as the flow board's toolbar
   buttons do, rather than the theme's dashed border; the tint stays while its
   panel is open. The border keeps the control's own colour and style. */
.page-control.dev-toggle:hover,
.page-control.dev-toggle[aria-expanded="true"] {
  border: 1px solid var(--control-border);
  background: var(--surface-hover);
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

  const isToggle = (o: ThemeOption | ThemeToggle): o is ThemeToggle => "onValue" in o;
  const offers = (o: ThemeOption | ThemeToggle, value: string): boolean =>
    isToggle(o) ? value === o.onValue || value === o.offValue : o.values.some((v) => v.value === value);

  /** The stored value if it's still one this option offers, else the fallback. */
  const currentValue = (o: ThemeOption | ThemeToggle): string => {
    const stored = readRaw(KEY_PREFIX + o.key);
    if (stored !== null && offers(o, stored)) return stored;
    return isToggle(o) ? o.offValue : o.fallback;
  };

  const applyOption = (o: ThemeOption | ThemeToggle, value: string): void => {
    document.documentElement.setAttribute(o.attr, value);
    writeRaw(KEY_PREFIX + o.key, value);
  };

  // Apply the stored values and their CSS now: this runs from <head>, before the
  // first paint, so a page loads in its saved layout instead of painting the
  // default and then jumping to it.
  for (const o of OPTIONS) document.documentElement.setAttribute(o.attr, currentValue(o));

  const applyFontSize = (size: string | null): void => {
    if (size === null || size === FONT_SIZE.fallback) document.documentElement.style.removeProperty("--dev-font-size");
    else document.documentElement.style.setProperty("--dev-font-size", size);
  };
  const storedSize = (): string => {
    const parsed = parseSize(readRaw(FONT_SIZE.key));
    return parsed === null ? FONT_SIZE.fallback : `${parsed.n}${parsed.unit}`;
  };
  applyFontSize(storedSize());

  const storedMono = (): string => {
    const v = readRaw(MATH_MONO.key);
    return MATH_MONO.values.some((o) => o.value === v) ? v! : MATH_MONO.fallback;
  };
  const applyMono = (value: string): void => {
    if (value === MATH_MONO.fallback) document.documentElement.removeAttribute(MATH_MONO.attr);
    else document.documentElement.setAttribute(MATH_MONO.attr, value);
  };
  applyMono(storedMono());

  const styleEl = document.createElement("style");
  styleEl.id = "__dev-theme-ui";
  // Unlayered, so it outranks the theme's layered body rule; unset, it is not there.
  styleEl.textContent = "body { font-size: var(--dev-font-size, 12pt); }" + MATH_MONO_CSS + EDIT_OUTLINE_CSS + LAYOUT_CSS + CHROME_CSS;
  document.head.append(styleEl);

  // The dev server loads this file as a blocking <head> script, so everything
  // above runs before first paint. The chrome below needs <body> and the
  // page's `.page-controls`, so it waits for the document to be parsed.
  const buildChrome = (): void => {
    // ---- chrome ----------------------------------------------------------------

    const mkBtn = (html: string, title: string, cls: string): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button"; b.innerHTML = html; b.title = title; b.className = cls;
      return b;
    };

    /** A row: the name in the first column, what is operated (right-aligned) in the second. */
    const mkRow = (tag: "div" | "label", name: string, ...controls: HTMLElement[]): HTMLElement => {
      const row = document.createElement(tag);
      row.className = "dev-row";
      const label = document.createElement("span");
      label.className = "dev-row-label";
      label.textContent = name;
      const cell = document.createElement("div");
      cell.className = "dev-controls";
      cell.append(...controls);
      row.append(label, cell);
      return row;
    };

    /** Show `el` only while `query` matches, following changes (a window resized, a mouse plugged in). */
    const showWhere = (el: HTMLElement, query: string): void => {
      const mq = window.matchMedia(query);
      const apply = (): void => { el.hidden = !mq.matches; };
      mq.addEventListener("change", apply);
      apply();
    };

    const panel = document.createElement("div");
    panel.id = "__dev-theme-ui-root";
    // A page menu: while open (data-open="true"), the floating TOC neither peeks nor stays over it (toc-float.ts).
    panel.dataset.pageMenu = "";
    const head = document.createElement("span");
    head.className = "dev-head";
    head.textContent = "dev";
    panel.append(head);

    /** One labelled on/off button: aria-pressed is the state, the eye (open when on, struck when off) its picture. */
    const renderToggle = (o: ThemeToggle): HTMLElement => {
      const b = mkBtn("", "", "dev-value");
      const show = (on: boolean): void => {
        const name = `${o.label}: ${on ? "turn off" : "turn on"}`;
        b.innerHTML = on ? ICON_ON : ICON_OFF;
        b.title = name;
        b.setAttribute("aria-label", name);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      };
      b.addEventListener("click", () => {
        const on = b.getAttribute("aria-pressed") !== "true";
        applyOption(o, on ? o.onValue : o.offValue);
        show(on);
      });
      show(currentValue(o) === o.onValue);
      const row = mkRow("div", o.label, b);
      row.dataset["option"] = o.key;
      return row;
    };

    /** One labelled segmented control; selected state is aria-pressed, painted by CSS. */
    const renderRow = (o: ThemeOption): HTMLElement => {
      const group = document.createElement("div");
      group.className = "dev-group";

      const buttons = o.values.map((v) => {
        const b = mkBtn(v.icon, o.label + ": " + v.label, "dev-value");
        b.setAttribute("aria-label", o.label + ": " + v.label);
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

      const row = mkRow("div", o.label, group);
      row.dataset["option"] = o.key;
      if (o.media !== undefined) showWhere(row, o.media);
      return row;
    };

    for (const o of OPTIONS) panel.append(isToggle(o) ? renderToggle(o) : renderRow(o));

    /** One labelled slider with a readout; writes the number on every input. */
    const renderRange = (r: RangeOption): HTMLElement => {
      const input = document.createElement("input");
      input.type = "range";
      input.min = String(r.min);
      input.max = String(r.max);
      input.step = String(r.step);
      const stored = Number(readRaw(r.key));
      const start = readRaw(r.key) !== null && Number.isFinite(stored) && stored >= r.min && stored <= r.max ? stored : r.fallback;
      input.value = String(start);

      const out = document.createElement("output");
      out.className = "dev-value-out";
      out.textContent = r.format(start);

      input.addEventListener("input", () => {
        writeRaw(r.key, input.value);
        out.textContent = r.format(Number(input.value));
      });
      const row = mkRow("label", r.label, input, out);
      row.title = r.hint;
      return row;
    };

    for (const r of RANGES) panel.append(renderRange(r));

    /** Text size: presets, and the size as a number in px or pt; each change applies at once. */
    const renderFontSize = (): HTMLElement => {
      const group = document.createElement("div");
      group.className = "dev-group";
      const presets = FONT_SIZE.presets.map((p) => {
        const b = mkBtn(p.short, `Text: ${p.label} (${p.value})`, "dev-value");
        b.setAttribute("aria-label", `Text: ${p.label}`);
        group.append(b);
        return { value: p.value, el: b };
      });
      const number = document.createElement("input");
      number.type = "number";
      number.className = "dev-size";
      number.setAttribute("aria-label", "Text size");
      const unit = document.createElement("select");
      unit.className = "dev-unit";
      unit.setAttribute("aria-label", "Text size unit");
      for (const u of Object.keys(FONT_SIZE.units)) unit.append(new Option(u, u));

      const show = (size: string): void => {
        const parsed = parseSize(size) ?? parseSize(FONT_SIZE.fallback)!;
        const limits = FONT_SIZE.units[parsed.unit];
        unit.value = parsed.unit;
        number.min = String(limits.min);
        number.max = String(limits.max);
        number.step = String(limits.step);
        number.value = String(parsed.n);
        for (const b of presets) b.el.setAttribute("aria-pressed", b.value === size ? "true" : "false");
      };
      const choose = (size: string): void => {
        writeRaw(FONT_SIZE.key, size);
        applyFontSize(size);
        show(size);
      };
      for (const b of presets) b.el.addEventListener("click", () => { choose(b.value); });
      number.addEventListener("input", () => {
        const size = `${number.value}${unit.value}`;
        // Mid-typing ("1" on the way to "14") is not a size yet: leave the page as it is.
        if (parseSize(size) === null) return;
        writeRaw(FONT_SIZE.key, size);
        applyFontSize(size);
        for (const b of presets) b.el.setAttribute("aria-pressed", b.value === size ? "true" : "false");
      });
      number.addEventListener("change", () => { show(storedSize()); });
      // Switching unit keeps the size the page shows: 1pt is 4/3 px.
      unit.addEventListener("change", () => {
        const was = parseSize(storedSize())!;
        const to = unit.value as FontUnit;
        const px = was.unit === "px" ? was.n : (was.n * 4) / 3;
        const n = to === "px" ? Math.round(px) : Math.round((px * 3) / 4 * 2) / 2;
        const { min, max } = FONT_SIZE.units[to];
        choose(`${Math.min(max, Math.max(min, n))}${to}`);
      });
      show(storedSize());
      return mkRow("div", "Text", group, number, unit);
    };
    panel.append(renderFontSize());

    /** The math typewriter face: a select, applied at once. */
    const renderMathMono = (): HTMLElement => {
      const select = document.createElement("select");
      select.className = "dev-unit dev-mono";
      select.setAttribute("aria-label", "Typewriter face in math");
      for (const o of MATH_MONO.values) select.append(new Option(o.label, o.value));
      select.value = storedMono();
      select.addEventListener("change", () => {
        writeRaw(MATH_MONO.key, select.value);
        applyMono(select.value);
      });
      return mkRow("label", "Math mono", select);
    };
    panel.append(renderMathMono());

    /**
     * The editors' keys: click a key, press the new one (Escape keeps the
     * old, Backspace puts back the default). Saved at once; the editors read
     * them on every press.
     */
    const renderKeys = (): HTMLElement => {
      const heading = document.createElement("div");
      heading.className = "dev-section";
      heading.textContent = "Editor keys";
      const rows = HOTKEYS.map((h: HotkeyInfo) => {
        const key = mkBtn("", `${h.label}: click, then press the new key (Backspace: default ${h.fallback})`, "dev-key");
        key.dataset["action"] = h.action;
        const show = (): void => { key.textContent = bindings()[h.action]; delete key.dataset["recording"]; };
        key.addEventListener("click", () => {
          key.dataset["recording"] = "";
          key.textContent = "Press keys…";
        });
        key.addEventListener("keydown", (event) => {
          if (key.dataset["recording"] === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") { show(); return; }
          if (event.key === "Backspace") { setBinding(h.action, null); show(); return; }
          const binding = bindingOf(event);
          if (binding !== null) { setBinding(h.action, binding); show(); }
        });
        key.addEventListener("blur", show);
        window.addEventListener(HOTKEYS_CHANGED, show);
        show();
        return mkRow("div", h.label, key);
      });
      const section = document.createElement("div");
      section.className = "dev-list";
      section.append(heading, ...rows);
      // Keys mean nothing on a touch-only screen (no keyboard to press them on).
      showWhere(section, KEYS_MEDIA);
      return section;
    };
    panel.append(renderKeys());

    /**
     * What touch does in the editors (source-edit/taps.ts, lift.ts), laid out
     * as the keys are: the action, and the gesture where the key would be.
     * Shown wherever a finger can touch the page.
     */
    const renderTouch = (): HTMLElement => {
      const heading = document.createElement("div");
      heading.className = "dev-section";
      heading.textContent = "Touch";
      const rows = TOUCH.map((t) => {
        const gesture = document.createElement("span");
        gesture.className = "dev-gesture";
        gesture.innerHTML = glyph(t.icon, 14);
        const name = document.createElement("span");
        name.textContent = t.gesture;
        gesture.append(name);
        return mkRow("div", t.action, gesture);
      });
      const section = document.createElement("div");
      section.className = "dev-list";
      section.append(heading, ...rows);
      showWhere(section, TOUCH_MEDIA);
      return section;
    };
    panel.append(renderTouch());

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
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", buildChrome);
  else buildChrome();
})();
