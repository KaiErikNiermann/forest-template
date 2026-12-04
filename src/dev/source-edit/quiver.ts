/*
 * In-page diagram editing with the vendored q.uiver (vendor/quiver).
 *
 * A LaTeX figure (`figure.tex-figure[data-src]`) whose source holds exactly
 * one tikz-cd diagram is marked editable. Clicking it opens q.uiver in an
 * iframe in its place, from the stored `#q=` payload when there is one (quiver's
 * lossless encoding) and through quiver's tikz-cd parser otherwise, with its
 * diagnostics shown. Compact mode hides quiver's panel and toolbar so the
 * diagram has the room; expanding shows the whole editor in a large overlay.
 * Saving (the check, or Ctrl+S inside the editor) exports tikz-cd from quiver
 * and writes back only the diagram and its stored URLs
 * (src/build/quiver-source.ts), through the same stale-checked splice as
 * the math editor. A diagram nobody changed writes nothing.
 *
 * The iframe is same-origin (served at /__dev/quiver/), so this module calls
 * quiver directly through the `window.quiver_ui` its vendoring patch exposes.
 */

import type { SourceSpan } from "../../build/source-span";
import { applyQuiverEdit, parseQuiverExport, parseQuiverSource, type QuiverSource } from "../../build/quiver-source";
import { addStyles, confirmWrite, errorBox, onContentSwapped, readSource, registerBusy, registerOpener, spanOf, writeSource } from "./core";
import { loadMacros } from "./math";
import { enqueueWrite, notice } from "./pending";
import { GLYPHS, lucide } from "../icons";

/** The parts of quiver's `UI` this module uses (vendor/quiver/src/ui.mjs, class UI). */
interface QuiverUi {
  readonly quiver: {
    export: (format: "tikz-cd", settings: unknown, options: unknown, definitions: unknown) => { data: string };
    import: (ui: QuiverUi, format: "tikz-cd", data: string, settings: unknown) => { diagnostics: readonly unknown[] };
  };
  readonly settings: unknown;
  options: () => unknown;
  definitions: () => unknown;
  load_macros: (definitions: string) => void;
  scale_to_fit: () => void;
}

// Set inside quiver's iframe by vendor/quiver/patches/0001-embed.patch.
declare global {
  interface Window {
    quiver_ui?: QuiverUi;
    quiver_loaded?: boolean;
  }
}

const EDITOR_URL = "/__dev/quiver/index.html";
const LOAD_TIMEOUT_MS = 15_000;

const CSS = `
figure[data-quiver-edit] { cursor: pointer; }
.dev-quiver {
  display: flex; flex-direction: column; gap: 4px; margin-block: 1em;
  border: 1px solid var(--link-color, #174d8b); border-radius: var(--radius-md, 4px);
  background: var(--bg-color, #fff); color: var(--text-color, #1b1b21);
}
.dev-quiver[data-mode="expanded"] {
  position: fixed; inset: 3vh 3vw; z-index: 2147483000; margin: 0;
  box-shadow: 0 0 0 100vmax rgb(0 0 0 / 0.45);
}
.dev-quiver-bar {
  display: flex; align-items: center; gap: 4px; padding: 4px 4px 0 8px;
  font: 0.8125rem/1.45 system-ui, sans-serif;
}
.dev-quiver-status { flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0.75; }
.dev-quiver-bar button {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  inline-size: 28px; block-size: 28px; padding: 0; border: 0; border-radius: var(--radius-md, 4px);
  background: transparent; color: inherit; cursor: pointer;
}
.dev-quiver-bar button:hover { background: var(--surface-hover, rgb(0 100 255 / 0.06)); }
.dev-quiver-bar button:focus-visible { outline: 2px solid var(--link-color, #174d8b); outline-offset: 1px; }
.dev-quiver-bar svg { inline-size: 16px; block-size: 16px; flex: none; }
.dev-quiver-bar button[aria-busy="true"] svg { animation: dev-quiver-spin 0.9s linear infinite; }
@keyframes dev-quiver-spin { to { transform: rotate(360deg); } }
.dev-quiver iframe { display: block; inline-size: 100%; block-size: var(--dev-quiver-height, 360px); border: 0; border-radius: 0 0 var(--radius-md, 4px) var(--radius-md, 4px); }
.dev-quiver[data-mode="expanded"] iframe { flex: 1; block-size: auto; }
figure.dev-quiver-saved { opacity: 0.5; }
/* Stepped aside while its save is written (its display would otherwise win over the attribute). */
.dev-quiver[hidden] { display: none; }
`;

/**
 * quiver has no dark theme, and its chrome (toolbar, panels) is already dark,
 * so only the canvas changes, to the page's own colours (--host-bg/--host-ink,
 * copied from the page's --bg-color/--text-color). Recoloured by what quiver
 * draws, not inverted:
 *
 * - Labels inherit the body's colour; a label given its own colour carries it
 *   inline and keeps it.
 * - Arrows in the default colour carry stroke/fill="hsla(0, 0%, 0%, 1)"
 *   (Colour.css(), vendor/quiver/src/ds.mjs); other colours are left alone.
 *   Literal black/white in arrow.mjs are masks and knock-outs, never matched.
 * - Cell highlights are quiver's --cell-* variables, black at 10-20%; white here.
 * - The grid is a canvas stroked in lightgrey, which CSS cannot recolour, so it
 *   is dimmed instead.
 */
const DARK_FRAME_CSS = `
body.host-dark {
  background: var(--host-bg); color: var(--host-ink);
  --cell-hover: hsla(0, 0%, 100%, 0.1);
  --cell-selected: hsla(0, 0%, 100%, 0.2);
  --cell-source: hsla(0, 0%, 100%, 0.2);
  --cell-target: hsla(0, 0%, 100%, 0.2);
}
body.host-dark svg [stroke="hsla(0, 0%, 0%, 1)"]:not(mask *) { stroke: var(--host-ink); }
body.host-dark svg [fill="hsla(0, 0%, 0%, 1)"]:not(mask *) { fill: var(--host-ink); }
body.host-dark .grid { opacity: 0.25; }
body.host-dark .focus-point { color: hsla(0, 0%, 100%, 0.4); }
body.host-dark .focus-point.revealed { background: hsla(0, 0%, 100%, 0.1); }
`;

/**
 * Inside quiver's document: compact mode hides the chrome that would cover the
 * diagram. The side panel is where labels and arrow styles are edited, so it
 * comes back while a cell is selected (quiver marks it `.selected`, ui.mjs).
 */
const FRAME_CSS = `
#welcome-pane, #logo-link { display: none; }
body.host-compact .toolbar, body.host-compact .panel.global { display: none; }
body.host-compact:not(:has(.cell.selected)) .panel { display: none; }
${DARK_FRAME_CSS}`;

// Lucide glyphs, drawn at 16px in currentColor (src/dev/icons.ts).
const ICONS = {
  expand: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/>',
  collapse: '<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="M14 10l7-7"/><path d="M3 21l7-7"/>',
  save: GLYPHS.check,
  cancel: GLYPHS.x,
  working: GLYPHS["loader-circle"],
} as const;

const icon = (name: keyof typeof ICONS): string => lucide(ICONS[name]);

const button = (name: keyof typeof ICONS, label: string): HTMLButtonElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.innerHTML = icon(name);
  b.setAttribute("aria-label", label);
  b.title = label;
  return b;
};

interface Session {
  readonly figure: HTMLElement;
  readonly span: SourceSpan;
  readonly original: string;
  readonly source: QuiverSource;
  readonly box: HTMLElement;
  readonly frame: HTMLIFrameElement;
  readonly status: HTMLElement;
  readonly save: HTMLButtonElement;
  ui: QuiverUi | null;
  /** quiver's export right after loading: a save that matches it changed nothing. */
  baseline: string | null;
  error: HTMLElement | null;
}

let session: Session | null = null;

/** The forest's math macros as the `\newcommand` lines quiver's macro box accepts. */
const quiverMacroText = async (): Promise<string> => {
  const table = await loadMacros();
  return Object.entries(table)
    .map(([name, value]) => {
      const { def, args } = value as { def: string; args: number };
      // \notation's own definition uses \htmlData, which quiver's KaTeX does not trust.
      const body = name === "notation" ? "#2" : def;
      return `\\newcommand{\\${name}}${args > 0 ? `[${args}]` : ""}{${body}}`;
    })
    .filter((line) => !line.includes("\n"))
    .join("\n");
};

const waitForQuiver = async (frame: HTMLIFrameElement): Promise<QuiverUi> => {
  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  for (;;) {
    const win = frame.contentWindow;
    if (win?.quiver_loaded === true && win.quiver_ui !== undefined) return win.quiver_ui;
    if (Date.now() > deadline) throw new Error(`quiver did not load within ${LOAD_TIMEOUT_MS / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const exportTikzcd = (ui: QuiverUi): string => ui.quiver.export("tikz-cd", ui.settings, ui.options(), ui.definitions()).data;

const showError = (s: Session, message: string, detail?: string): void => {
  s.error?.remove();
  s.error = errorBox(message, detail);
  // Inside the box, under its bar: expanded, the box is a fixed layer over the whole page, and a sibling after it is hidden behind it.
  s.box.querySelector(".dev-quiver-bar")?.after(s.error);
};

const close = (s: Session): void => {
  if (session === s) session = null;
  s.box.remove();
  s.error?.remove();
  s.figure.hidden = false;
};

const setMode = (s: Session, mode: "compact" | "expanded", toggle: HTMLButtonElement): void => {
  s.box.dataset["mode"] = mode;
  s.frame.contentDocument?.body.classList.toggle("host-compact", mode === "compact");
  toggle.innerHTML = icon(mode === "compact" ? "expand" : "collapse");
  const label = mode === "compact" ? "Expand to the full editor" : "Back to compact";
  toggle.setAttribute("aria-label", label);
  toggle.title = label;
};

/** Match the editor's canvas to the page's theme (`data-theme` on the page's root). */
const syncTheme = (s: Session): void => {
  const body = s.frame.contentDocument?.body;
  if (body === undefined) return;
  const page = getComputedStyle(document.documentElement);
  body.style.setProperty("--host-bg", page.getPropertyValue("--bg-color").trim() || "#0f1117");
  body.style.setProperty("--host-ink", page.getPropertyValue("--text-color").trim() || "#f4f6ff");
  body.classList.toggle("host-dark", document.documentElement.dataset["theme"] === "dark");
};

const themeWatcher = new MutationObserver(() => {
  if (session !== null) syncTheme(session);
});
themeWatcher.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

const save = async (s: Session): Promise<void> => {
  if (s.ui === null || s.save.getAttribute("aria-busy") === "true") return;
  const data = exportTikzcd(s.ui);
  if (data === s.baseline) { close(s); return; }
  const exported = parseQuiverExport(data);
  if (exported === null) { showError(s, "Not written: quiver's export had no diagram in it.", data); return; }

  // Done at Save: quiver steps aside (hidden, not closed, so a refused write loses
  // nothing) and the figure shows it is waiting for its rebuild, whose LaTeX build
  // makes its image; the write goes in the background, in order with the file's
  // other writes, and quiver closes once it lands.
  const text = applyQuiverEdit(s.original, s.source, exported);
  s.box.hidden = true;
  s.figure.hidden = false;
  s.figure.classList.add("dev-quiver-saved");
  s.figure.title = "Saving; recompiling";
  if (session === s) session = null;
  const result = await enqueueWrite(s.span.file, () => writeSource(s.figure, s.span, s.original, text), (r) => r.ok);
  if (result.ok) { close(s); confirmWrite(s.figure); return; }
  // Refused: quiver back as it was, with the reason, when nothing else has opened meanwhile.
  s.figure.classList.remove("dev-quiver-saved");
  s.figure.removeAttribute("title");
  if (session === null) {
    session = s;
    s.figure.hidden = true;
    s.box.hidden = false;
    s.save.innerHTML = icon("cancel");
    showError(s, result.message, result.detail);
    return;
  }
  close(s);
  const box = notice(`Diagram not written: ${result.message}`, []);
  s.figure.after(box);
};

const open = async (figure: HTMLElement): Promise<void> => {
  const span = spanOf(figure);
  if (span === null) return;
  const original = await readSource(span);
  const source = original === null ? null : parseQuiverSource(original);
  if (original === null || source === null) return;

  const box = document.createElement("div");
  box.className = "dev-quiver";
  box.style.setProperty("--dev-quiver-height", `${Math.max(figure.getBoundingClientRect().height + 80, 360)}px`);
  const bar = document.createElement("div");
  bar.className = "dev-quiver-bar";
  const status = document.createElement("span");
  status.className = "dev-quiver-status";
  status.textContent = "Loading quiver…";
  const toggle = button("expand", "Expand to the full editor");
  const saveButton = button("save", "Save to the tree (Ctrl+S)");
  const cancel = button("cancel", "Close without saving");
  bar.append(status, toggle, saveButton, cancel);
  const frame = document.createElement("iframe");
  frame.title = "quiver diagram editor";
  frame.src = source.payload === null ? EDITOR_URL : `${EDITOR_URL}#q=${source.payload}`;
  box.append(bar, frame);

  const s: Session = { figure, span, original, source, box, frame, status, save: saveButton, ui: null, baseline: null, error: null };
  session = s;
  figure.hidden = true;
  figure.after(box);
  cancel.addEventListener("click", () => close(s));
  toggle.addEventListener("click", () => setMode(s, s.box.dataset["mode"] === "compact" ? "expanded" : "compact", toggle));
  saveButton.addEventListener("click", () => void save(s));

  try {
    const ui = await waitForQuiver(frame);
    const doc = frame.contentDocument;
    if (doc !== null) {
      const style = doc.createElement("style");
      style.textContent = FRAME_CSS;
      doc.head.append(style);
      doc.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          e.stopPropagation();
          void save(s);
        }
      }, { capture: true });
    }
    setMode(s, "compact", toggle);
    syncTheme(s);
    ui.load_macros(await quiverMacroText());
    let note = "From the stored quiver URL";
    if (source.payload === null) {
      const { diagnostics } = ui.quiver.import(ui, "tikz-cd", original.slice(source.start, source.end), ui.settings);
      note = diagnostics.length === 0
        ? "Imported from tikz-cd (no stored quiver URL)"
        : `Imported from tikz-cd with ${diagnostics.length} warning${diagnostics.length === 1 ? "" : "s"}: check before saving`;
    }
    ui.scale_to_fit();
    s.ui = ui;
    s.baseline = exportTikzcd(ui);
    status.textContent = note;
  } catch (error: unknown) {
    status.textContent = "quiver failed to load";
    showError(s, "quiver failed to load.", error instanceof Error ? error.message : String(error));
  }
};

const onClick = (e: MouseEvent): void => {
  if (!(e.target instanceof Element) || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const figure = e.target.closest<HTMLElement>("figure[data-quiver-edit]");
  if (figure === null || figure.hidden || session !== null) return;
  // A quiver figure may sit in a link to q.uiver.app; the click edits instead.
  e.preventDefault();
  e.stopPropagation();
  void open(figure);
};

/** Mark the figures on the page whose source is one tikz-cd diagram. */
const markFigures = async (): Promise<void> => {
  const figures = [...document.querySelectorAll<HTMLElement>("figure.tex-figure[data-src]")];
  await Promise.all(figures.map(async (figure) => {
    const span = spanOf(figure);
    const text = span === null ? null : await readSource(span);
    if (text === null || parseQuiverSource(text) === null) return;
    figure.dataset["quiverEdit"] = "";
    figure.title = "Edit in quiver (Ctrl+click follows the link)";
  }));
};

export const initQuiverEditor = (): void => {
  addStyles(CSS);
  document.addEventListener("click", onClick, { capture: true });
  registerBusy(() => session !== null);
  void markFigures();
  // A figure is this editor's when its source holds one tikz-cd diagram.
  registerOpener(async (el) => {
    const figure = el.closest<HTMLElement>("figure.tex-figure[data-src]");
    const span = figure === null ? null : spanOf(figure);
    const text = span === null ? null : await readSource(span);
    if (figure === null || text === null || parseQuiverSource(text) === null || session !== null) return false;
    await open(figure);
    return true;
  }, (el) => el.closest("figure.tex-figure[data-src]") !== null);
  // Figures a rebuild swapped in are new elements, unmarked.
  onContentSwapped(() => { void markFigures(); });
};
