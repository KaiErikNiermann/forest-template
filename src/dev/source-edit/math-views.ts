/*
 * The parts of the in-page formula editor that are not MathLive: the text
 * field of the source views (with an optional layer that draws spaces, tabs
 * and line breaks) and the small switch that picks the view (math.ts).
 *
 * The whitespace marks live in a second element behind the text field. The
 * field's own value is never touched, so what is written back is what was
 * typed, marks or not.
 */

import { clearestSpot, textBoxesIn, type Box } from "./clear-spot";

export type MathView = "visual" | "source" | "whitespace";

export interface ViewChoice {
  readonly view: MathView;
  readonly label: string;
  readonly title: string;
}

export const VIEW_CHOICES: readonly ViewChoice[] = [
  { view: "visual", label: "Visual", title: "The formula as typeset, edited as a formula" },
  { view: "source", label: "Source", title: "The TeX as written" },
  { view: "whitespace", label: "Whitespace", title: "The TeX as written, with spaces, tabs and line breaks drawn" },
];

/** The layer's marks: a middle dot for a space, » for a tab, ¶ for a line break (all in Latin-1, so every font has them). */
const MARKS: Readonly<Record<string, string>> = { " ": "dev-ws-sp", "\t": "dev-ws-tab", "\n": "dev-ws-nl" };

export const VIEWS_CSS = String.raw`
.dev-source-box {
  position: relative; display: inline-block; vertical-align: middle; max-inline-size: 100%;
  border-radius: var(--radius-md, 4px);
  background: var(--bg-color, #fff); color: var(--text-color, #1b1b21);
}
.dev-source-box[data-display="block"] { display: block; margin-block: 1.15em; }
.dev-source-box[aria-busy="true"] { opacity: 0.6; }
/* The field and the mark layer share one box model and one font, so a mark sits exactly where its character is. */
.dev-source-box textarea.dev-source-text, .dev-ws-layer {
  box-sizing: border-box; margin: 0; padding: 4px 6px; border: 1px solid var(--link-color, #174d8b);
  font: 0.875rem/1.5 var(--font-mono, ui-monospace, monospace); font-variant-ligatures: none;
  tab-size: 4; white-space: pre; overflow-wrap: normal; letter-spacing: 0;
}
.dev-source-box textarea.dev-source-text {
  position: relative; display: block; background: transparent; resize: none; overflow: auto;
}
.dev-source-box[data-display="inline"] textarea.dev-source-text { inline-size: auto; min-block-size: 0; }
.dev-source-box[data-display="block"] textarea.dev-source-text { inline-size: 100%; }
.dev-ws-layer {
  position: absolute; inset: 0; border-color: transparent; overflow: hidden; pointer-events: none;
  color: transparent; user-select: none;
}
.dev-source-box:not([data-whitespace]) .dev-ws-layer { display: none; }
.dev-ws-sp, .dev-ws-tab, .dev-ws-nl { color: color-mix(in srgb, var(--text-color, #1b1b21) 45%, transparent); }
/* A tab is a tinted run as wide as the tab; its arrow sits at the start and takes no width. */
.dev-ws-tab { position: relative; background: color-mix(in srgb, var(--link-color, #174d8b) 14%, transparent); }
.dev-ws-tab::before, .dev-ws-nl::before { position: absolute; }
.dev-ws-tab::before { content: "\00bb"; inset-inline-start: 0; }
/* The pilcrow is drawn before the break and takes no width, so no line is wider than the field's. */
.dev-ws-nl::before { content: "\00b6"; }

.dev-view-bar:popover-open {
  position: fixed; inset: auto; margin: 0; display: flex; padding: 2px; gap: 0;
  border: 1px solid color-mix(in srgb, var(--text-color, #1b1b21) 30%, transparent);
  border-radius: var(--radius-md, 4px);
  background: var(--bg-color, #fff); color: var(--text-color, #1b1b21);
  font: 0.8125rem/1 var(--font-ui, system-ui, sans-serif);
}
.dev-view-bar button {
  display: flex; align-items: center; block-size: 1.5rem; padding: 0 0.5rem; margin: 0;
  border: 0; border-radius: calc(var(--radius-md, 4px) - 2px); background: transparent; color: inherit;
  font: inherit; font-weight: 400; cursor: pointer; white-space: nowrap;
}
.dev-view-bar button > span { display: block; }
@supports (text-box: trim-both cap alphabetic) {
  .dev-view-bar button > span { text-box: trim-both cap alphabetic; }
}
.dev-view-bar button:hover { background: color-mix(in srgb, var(--text-color, #1b1b21) 10%, transparent); }
/* The current view is bold text, nothing more: the tint means hover. */
.dev-view-bar button[aria-checked="true"] { font-weight: 700; }
.dev-view-bar button:focus-visible { outline: 1px dashed currentcolor; outline-offset: -2px; }
`;

export interface SourceBox {
  readonly root: HTMLElement;
  readonly area: HTMLTextAreaElement;
  /** Replace the text, without an input event. */
  setText(text: string): void;
  setWhitespace(on: boolean): void;
  /** Size the field to its text, for a formula inside a line. */
  fit(): void;
}

/** The layer's content for `text`: the same characters, with the whitespace ones wrapped in marks. */
const layerNodes = (text: string): Node[] => {
  const out: Node[] = [];
  let run = "";
  const flush = (): void => {
    if (run !== "") out.push(document.createTextNode(run));
    run = "";
  };
  for (const ch of text) {
    const cls = MARKS[ch];
    if (cls === undefined) { run += ch; continue; }
    flush();
    const mark = document.createElement("span");
    mark.className = cls;
    // A space is drawn as its dot, which is as wide in a monospace font; the others keep their character.
    mark.textContent = ch === " " ? "·" : ch;
    out.push(mark);
  }
  flush();
  // The field shows a last, empty line after a final break; so does the layer.
  out.push(document.createTextNode("​"));
  return out;
};

export const createSourceBox = (display: "inline" | "block", text: string): SourceBox => {
  const root = document.createElement("span");
  root.className = "dev-source-box";
  root.dataset["display"] = display;
  const layer = document.createElement("span");
  layer.className = "dev-ws-layer";
  layer.setAttribute("aria-hidden", "true");
  const area = document.createElement("textarea");
  area.className = "dev-source-text";
  area.spellcheck = false;
  area.wrap = "off";
  root.append(layer, area);

  const paint = (): void => { layer.replaceChildren(...layerNodes(area.value)); };
  const follow = (): void => { layer.scrollTop = area.scrollTop; layer.scrollLeft = area.scrollLeft; };
  const fit = (): void => {
    const lines = area.value.split("\n");
    area.rows = lines.length;
    if (display === "inline") area.cols = Math.max(...lines.map((l) => l.length), 6) + 2;
  };
  const box: SourceBox = {
    root,
    area,
    setText: (next) => { area.value = next; fit(); paint(); },
    setWhitespace: (on) => {
      if (on) root.dataset["whitespace"] = ""; else delete root.dataset["whitespace"];
      if (on) { paint(); follow(); }
    },
    fit,
  };
  area.addEventListener("input", () => { fit(); if (root.dataset["whitespace"] !== undefined) paint(); });
  area.addEventListener("scroll", follow);
  box.setText(text);
  return box;
};

export interface ViewBar {
  readonly root: HTMLElement;
  /** Show the switch over `anchor`, and keep it there while `anchor` moves or changes size. */
  show(anchor: () => HTMLElement): void;
  hide(): void;
  select(view: MathView): void;
  destroy(): void;
}

const GAP = 4;

const intersects = (a: Box, b: Box): boolean =>
  a.left < b.left + b.width && a.left + a.width > b.left
  && a.top < b.top + b.height && a.top + a.height > b.top;

/** The switch: a radio group in the top layer, placed above or beside the formula and clear of suggestions. */
export const createViewBar = (views: readonly MathView[], onPick: (view: MathView) => void, hint: string): ViewBar => {
  const root = document.createElement("div");
  root.className = "dev-view-bar";
  root.setAttribute("popover", "manual");
  root.setAttribute("role", "radiogroup");
  root.setAttribute("aria-label", "Formula view");
  root.title = hint;
  const buttons = new Map<MathView, HTMLButtonElement>();
  for (const choice of VIEW_CHOICES.filter((c) => views.includes(c.view))) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", "false");
    button.title = choice.title;
    const label = document.createElement("span");
    label.textContent = choice.label;
    button.append(label);
    button.addEventListener("click", () => { onPick(choice.view); });
    buttons.set(choice.view, button);
    root.append(button);
  }
  // A press must not take the focus off the field, or the field's focusout would count as clicking away.
  root.addEventListener("mousedown", (e) => { e.preventDefault(); });

  let anchor: (() => HTMLElement) | null = null;
  let frame = 0;
  /** For a formula in a line, which of its spots (inlineSpots) the switch took; chosen again on show and resize, kept while scrolling. */
  let spot: number | null = null;
  const observer = new ResizeObserver(() => { spot = null; place(); });
  /**
   * Where the switch may go beside a formula in a line: above it at its start, its end, or the end of its
   * block's column, and beside it when there is room. Errors and notices open below the field.
   */
  const inlineSpots = (field: HTMLElement, at: DOMRect, size: DOMRect): Box[] => {
    const fit = (left: number): number => Math.min(Math.max(left, GAP), Math.max(innerWidth - size.width - GAP, GAP));
    const column = (field.parentElement?.closest("p, li, td, th, dd, blockquote, figcaption") ?? field.closest("article"))?.getBoundingClientRect();
    const above = at.top - size.height - GAP;
    const lefts = [fit(at.left), fit(at.right - size.width), ...(column === undefined ? [] : [fit(column.right - size.width)])];
    const sideTop = Math.min(Math.max(at.top, GAP), Math.max(innerHeight - size.height - GAP, GAP));
    const sideLefts = [fit(at.left - size.width - GAP), fit(at.right + GAP)];
    return [
      ...lefts.map((left) => ({ top: above, left, width: size.width, height: size.height })),
      ...sideLefts.map((left) => ({ top: sideTop, left, width: size.width, height: size.height })),
    ];
  };
  const suggestionSpots = (at: DOMRect, size: DOMRect, popup: Box): Box[] => {
    const fit = (left: number): number => Math.min(Math.max(left, GAP), Math.max(innerWidth - size.width - GAP, GAP));
    const lefts = [fit(at.left), fit(at.right - size.width), fit(popup.left), fit(popup.left + popup.width - size.width)];
    const tops = [popup.top - size.height - GAP, popup.top + popup.height + GAP];
    const sideTop = Math.min(Math.max(at.top, GAP), Math.max(innerHeight - size.height - GAP, GAP));
    const sideLefts = [fit(popup.left - size.width - GAP), fit(popup.left + popup.width + GAP)];
    return [
      ...tops.flatMap((top) => lefts.map((left) => ({ top, left, width: size.width, height: size.height }))),
      ...sideLefts.map((left) => ({ top: sideTop, left, width: size.width, height: size.height })),
    ];
  };
  function place(): void {
    if (anchor === null || !root.matches(":popover-open")) return;
    root.style.visibility = "";
    const field = anchor();
    const at = field.getBoundingClientRect();
    const size = root.getBoundingClientRect();
    // A display formula has a margin to sit in, astride its top edge and at its end, clear of the line above
    // and of its own centred TeX.
    if (field.dataset["display"] === "block") {
      const above = at.top - size.height / 2;
      const left = Math.min(Math.max(at.right - size.width - GAP * 2, GAP), Math.max(innerWidth - size.width - GAP, GAP));
      root.style.top = `${above >= 0 ? above : at.bottom + GAP}px`;
      root.style.left = `${left}px`;
      return;
    }
    // A formula in a line: prefer a clear spot near the field and the suggestion menu, then cover the
    // least nearby text (the line above may be a title or a paragraph's last line).
    const suggestion = suggestionPanel?.classList.contains("is-visible") === true
      ? suggestionPanel.getBoundingClientRect()
      : null;
    const spots = [
      ...inlineSpots(field, at, size),
      ...(suggestion === null ? [] : suggestionSpots(at, size, suggestion)),
    ].filter((s) => s.top >= 0 && s.top + s.height <= innerHeight
      && s.left >= 0 && s.left + s.width <= innerWidth);
    const fieldClear = spots.filter((s) => !intersects(s, at)
      && (s.top + s.height <= at.top || s.left + s.width <= at.left || s.left >= at.right));
    const clear = suggestion === null ? fieldClear : fieldClear.filter((s) => !intersects(s, suggestion));
    if (suggestion !== null && clear.length === 0) { root.style.visibility = "hidden"; return; }
    const choices = suggestion === null ? fieldClear : clear;
    if (choices.length === 0) { root.style.top = `${at.bottom + GAP}px`; root.style.left = `${Math.max(at.left, GAP)}px`; return; }
    if (spot === null || spot >= choices.length) {
      const near = textBoxesIn(document.querySelector("article") ?? document.body, at.top - size.height - GAP, at.bottom + size.height + GAP, field);
      spot = clearestSpot(choices, [...near, at, ...(suggestion === null ? [] : [suggestion])]);
    }
    const chosen = choices[spot] ?? choices[0]!;
    root.style.top = `${chosen.top}px`;
    root.style.left = `${chosen.left}px`;
  }
  const schedule = (): void => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(place);
  };
  let suggestionPanel: HTMLElement | null = null;
  const suggestionObserver = new MutationObserver(() => { spot = null; schedule(); });
  const syncSuggestionPanel = (): void => {
    const next = document.getElementById("mathlive-suggestion-popover");
    if (next === suggestionPanel) return;
    suggestionObserver.disconnect();
    suggestionPanel = next;
    if (next !== null) suggestionObserver.observe(next, { attributes: true, attributeFilter: ["class", "style"], childList: true, subtree: true });
    spot = null;
    schedule();
  };
  const bodyObserver = new MutationObserver(syncSuggestionPanel);
  const bar: ViewBar = {
    root,
    show: (next) => {
      anchor = next;
      spot = null;
      if (!root.isConnected) document.body.append(root);
      if (!root.matches(":popover-open")) root.showPopover();
      observer.disconnect();
      observer.observe(next());
      bodyObserver.observe(document.body, { childList: true, subtree: true });
      syncSuggestionPanel();
      window.addEventListener("scroll", schedule, { capture: true, passive: true });
      window.addEventListener("resize", schedule);
      place();
    },
    hide: () => {
      observer.disconnect();
      bodyObserver.disconnect();
      suggestionObserver.disconnect();
      suggestionPanel = null;
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      if (root.matches(":popover-open")) root.hidePopover();
    },
    select: (view) => {
      for (const [v, button] of buttons) button.setAttribute("aria-checked", String(v === view));
    },
    destroy: () => { bar.hide(); root.remove(); },
  };
  return bar;
};
