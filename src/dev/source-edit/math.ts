/*
 * In-page math editing.
 *
 * Click a formula (`span.tex-src`), or on a touch screen double-tap it (a
 * tap there reads: a symbol shows its note, taps.ts). A formula inside a link
 * reads like the published page: one click or tap follows the link, once no
 * second one has come within the double-click window (DOUBLE_TAP_MS), and a
 * double click or double tap edits it, as for every other editor. If its source is a literal `#{…}` or
 * `##{…}`, it becomes a MathLive field holding the TeX as written, the forest's
 * math macros included (/__dev/math-macros.json), so `\baire` stays `\baire`.
 * If the formula came from a macro call, the call itself opens as text, since
 * that is what the author wrote. Enter or clicking away writes the edit back;
 * Escape cancels; a field nobody typed in writes nothing.
 */

import katex from "katex";
import { MathfieldElement } from "mathlive";
import { katexOptions } from "../../../theme/dev/javascript-source/katex-config";
import {
  mathSourceProblem,
  mergeTexEdit,
  parseMathSource,
  type MathSource,
  type SourceSpan,
} from "../../build/source-span";
import { addStyles, confirmWrite, errorBox, markSurface, readSource, registerBusy, registerOpener, spanOf, whileOpening, writeSource } from "./core";
import { bindings, pressed } from "../hotkeys";
import { createSourceBox, createViewBar, VIEWS_CSS, type MathView, type SourceBox, type ViewBar } from "./math-views";
import { enqueueWrite, notice } from "./pending";
import { DOUBLE_TAP_MS, SWALLOW_MS } from "./gesture";
import { lastPointerWasTouch, onDoubleTap } from "./taps";
import { FORMULA_CLOSED, type FormulaClosed } from "../events";

// The page already loads KaTeX's fonts, which are the ones MathLive draws with;
// with them present it loads nothing, and it has no sounds to play.
MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;

const CSS = String.raw`
/* \text{} in KaTeX's own text face, as the page draws it: MathLive's default is the system UI font. Every field
   (formulas, rule and cell editors): the property inherits into its shadow root. */
math-field { --text-font-family: KaTeX_Main, "Times New Roman", serif; }
math-field.dev-source-math {
  /* No tint on text runs (\texttt, \text) or the structure holding the caret: the formula reads as on the page. */
  --highlight-text: transparent; --text-highlight-background-color: transparent; --contains-highlight-background-color: transparent;
  /* Selected glyphs keep the text colour (MathLive's default turns them black, unreadable in dark mode) on the page's selection blue. */
  --selection-background-color: var(--selection-bg, #b4d5fe); --selection-color: var(--text-color, #1b1b21);
  --latex-color: color-mix(in srgb, var(--text-color, #1b1b21) 45%, #77bfff 55%);
  display: inline-block;
  font-size: 1.15em; /* .katex's size in theme/katex.min.css, so the formula does not jump */
  border-radius: var(--radius-md, 4px);
  background: var(--bg-color, #fff); color: var(--text-color, #1b1b21);
}
/* An inline field takes the formula's place in its line without making the
   line taller (measured on 0008: the line grew 15 px with MathLive's own
   padding and line height; 0 px with these); baseline alignment keeps the
   formula where the text expects. It is shown as a scope of its paragraph, as
   an \em being typed in is (text.ts, TASK-1.42): a flat tint of the text's own
   colour, no frame and no box of the page's background, which read as a
   separate field set into the line (seen on a phone, 2026-12-02). */
math-field.dev-source-math[data-display="inline"] {
  padding: 0 1px; min-inline-size: 1ch; line-height: 1; vertical-align: baseline;
  border: 0; /* MathLive's own default border, which would add 2px */
  border-radius: 2px;
  background: color-mix(in srgb, currentColor 16%, transparent);
  outline: none; /* the browser's focus ring would frame it again; the caret and the tint say it is being edited */
}
math-field.dev-source-math[data-display="inline"]::part(container) { padding: 0; line-height: 1; }
math-field.dev-source-math[data-display="inline"]::part(content) { padding: 0 0.12em; line-height: 1; }
math-field.dev-source-math[data-display="block"] {
  display: block; margin-block: 1.15em; padding: 0.8em 1em;
  border: 1px solid var(--hr-color, #d6d6d6);
}
/* Display math is centred on the page (KaTeX's .katex-display); so is its field. */
math-field.dev-source-math[data-display="block"]::part(content) { justify-content: center; }
math-field.dev-source-math[aria-busy="true"] { opacity: 0.6; }
math-field.dev-source-math::part(virtual-keyboard-toggle),
math-field.dev-source-math::part(menu-toggle) { display: none; }
textarea.dev-source-text {
  display: block; inline-size: 100%; box-sizing: border-box; min-block-size: 3lh;
  font: 0.875rem/1.5 var(--font-mono, ui-monospace, monospace);
  padding: 4px 6px; border: 1px solid var(--link-color, #174d8b);
  border-radius: var(--radius-md, 4px);
  background: var(--bg-color, #fff); color: var(--text-color, #1b1b21);
}
/* A macro call inside a line stays in the line, one row at the width of its text. */
textarea.dev-source-text[data-display="inline"] {
  display: inline-block; inline-size: auto; max-inline-size: 100%;
  min-block-size: 0; vertical-align: middle; resize: horizontal;
}
`;

/**
 * The page sets math in Euler Math (theme/katex.min.css: `.katex` and its
 * `.mathnormal` letters), where MathLive would use KaTeX's fonts. These are the
 * classes MathLive gives variables, Greek and upright roman (digits, \sin),
 * restyled inside the field's shadow root so the formula keeps its look.
 */
const FIELD_CSS = String.raw`
.ML__mathit, .ML__cmr, .lcGreek.ML__mathbf {
  font-family: "Euler Math", KaTeX_Math, KaTeX_Main;
  font-style: normal;
}
.ML__raw-latex {
  font-family: var(--code-font-stack, monospace);
  font-size: calc(0.8em - 1pt);
}
.ML__selection { border-radius: var(--radius-sm, 3px); }
/* \texttt as the page sets it: the math typewriter token (theme/css/tokens/type.css), which reaches into the field's shadow root as custom properties do. */
.ML__tt {
  font-family: var(--math-mono-font, KaTeX_Typewriter);
  font-size: calc(var(--math-mono-scale, 1) * 1em);
}`;

/**
 * Ctrl+←/→ moves by word (Shift extends), as in a text editor; MathLive binds
 * Ctrl to "group start/end" and words to Alt, which stays too.
 */
export const wordKeys = (field: MathfieldElement): void => {
  const ctrl = (k: string): boolean => /^(shift\+)?ctrl\+\[Arrow(Left|Right)\]$/.test(k) || k === "ctrl+a";
  field.keybindings = [
    ...field.keybindings.filter((b) => !ctrl(b.key)),
    { key: "ctrl+[ArrowLeft]", command: "moveToPreviousWord" },
    { key: "ctrl+[ArrowRight]", command: "moveToNextWord" },
    { key: "shift+ctrl+[ArrowLeft]", command: "extendToPreviousWord" },
    { key: "shift+ctrl+[ArrowRight]", command: "extendToNextWord" },
    // Select all of the field, also from inside a fraction or a group.
    { key: "ctrl+a", command: "selectAll" },
  ];
};

/** What the keyboard sink holds between keys on a touch keyboard: something for the keyboard's Backspace to delete. */
const SINK_FILL = "\u200B";
/** How soon after a composition ends Firefox's own keydown for its last letter comes (it came in the same task). */
const COMPOSITION_ECHO_MS = 300;

/** Keep `sink` holding SINK_FILL, with the caret after it, unless a composition is under way. */
const refillSink = (sink: HTMLElement, composing: () => boolean): void => {
  setTimeout(() => {
    if (composing() || !sink.isConnected) return;
    if (sink.textContent !== SINK_FILL) sink.textContent = SINK_FILL;
    const root = sink.getRootNode() as ShadowRoot | Document;
    if (root.activeElement !== sink || sink.firstChild === null) return;
    window.getSelection()?.collapse(sink.firstChild, SINK_FILL.length);
  }, 0);
};

/**
 * The device's own keyboard for a mounted MathLive field (TASK-1.40), measured in Firefox for Android with
 * Gboard (Waydroid, 2026-12-01; mathlive 0.111.4):
 *
 * - MathLive's keyboard sink is a contenteditable span with inputmode=none, always (mathlive.mjs:39432),
 *   counting on its own virtual keyboard, which on a touch screen it shows 300 ms after a field takes focus
 *   (:29208-29217). So on a phone the system keyboard went away when a formula opened, and MathLive's, drawn
 *   outside the field, turned a tap into a press outside the editor, which closed it. Here MathLive's own is
 *   never shown and the sink asks for text.
 * - Gboard composes a word; at its end MathLive inserts the composed text (onCompositionEnd), and Firefox then
 *   also fires a keydown for its last letter, which MathLive takes as a second keystroke: "x" became "xx",
 *   MathLive's shortcut for \times. That keydown is dropped.
 * - MathLive keeps the sink empty, so with no composition under way Gboard's Backspace has nothing to delete
 *   and Firefox reports nothing at all: Backspace did nothing. The sink keeps one zero-width character with the
 *   caret after it, and the beforeinput that deleting it makes is MathLive's deleteBackward (MathLive inserts
 *   an input's data, never the sink's content, so the character never reaches the formula).
 *
 * A desktop keyboard sends real keydowns MathLive handles before any of this; nothing changes there.
 */
export const systemKeyboard = (field: MathfieldElement): void => {
  field.mathVirtualKeyboardPolicy = "manual";
  const sink = field.shadowRoot?.querySelector<HTMLElement>("[part=keyboard-sink]");
  if (sink == null) return;
  sink.setAttribute("inputmode", "text");
  sink.setAttribute("enterkeyhint", "done");
  let composing = false;
  let composed = { text: "", at: -Infinity };
  /** When MathLive last had a Backspace or Delete keydown of its own: the beforeinput after it is not a second one. */
  let deleteKeyAt = -Infinity;
  const isComposing = (): boolean => composing;
  sink.addEventListener("compositionstart", () => { composing = true; });
  sink.addEventListener("compositionend", (e) => {
    composing = false;
    composed = { text: e.data, at: e.timeStamp };
    refillSink(sink, isComposing);
  });
  for (const type of ["input", "keydown", "focus"] as const) sink.addEventListener(type, () => { refillSink(sink, isComposing); });
  // On the host, in the capture phase: before MathLive's own listeners on the sink.
  field.addEventListener("keydown", (e) => {
    if (e.key === "Backspace" || e.key === "Delete") deleteKeyAt = e.timeStamp;
    const echo = !composing && e.key.length === 1 && composed.text.endsWith(e.key) && e.timeStamp - composed.at < COMPOSITION_ECHO_MS;
    if (!echo) return;
    composed = { text: "", at: -Infinity };
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true });
  field.addEventListener("beforeinput", (e) => {
    if (composing || e.timeStamp - deleteKeyAt < COMPOSITION_ECHO_MS) return;
    const command = e.inputType === "deleteContentBackward" ? "deleteBackward" : (e.inputType === "deleteContentForward" ? "deleteForward" : null);
    if (command === null) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    field.executeCommand(command);
    refillSink(sink, isComposing);
  }, { capture: true });
  refillSink(sink, isComposing);
};

let fieldSheet: CSSStyleSheet | null = null;
export const adoptFieldStyles = (field: MathfieldElement): void => {
  const root = field.shadowRoot;
  if (root === null) return;
  if (fieldSheet === null) {
    fieldSheet = new CSSStyleSheet();
    fieldSheet.replaceSync(FIELD_CSS);
  }
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, fieldSheet];
};

interface Session {
  readonly host: HTMLElement;
  readonly span: SourceSpan;
  /** The source bytes as read when the editor opened: what the write expects. */
  readonly original: string;
  /** The MathLive field; null for math a macro call produced, which is edited as text. */
  readonly visual: MathfieldElement | null;
  /** The text field of the source views, and the only one of a macro call. */
  readonly box: SourceBox;
  readonly bar: ViewBar;
  /** The formula as it stands, as the author wrote it, without what the visual field has yet to give back (math only). */
  base: MathSource | null;
  view: MathView;
  /** A switch of views is moving the focus: the focus leaving the old field is not a click away. */
  switching: boolean;
  error: HTMLElement | null;
  saving: boolean;
  /**
   * Whether the author changed anything in the visual field. A math field
   * cannot be compared with the source text: with the macro table loaded
   * MathLive re-serialises at once (`\baire \cup x` comes back as
   * `\baire\cup x`), and writing that on blur would rewrite a formula nobody
   * touched.
   */
  dirty: boolean;
  /**
   * The field's value as loaded (MathLive's own serialisation of the formula).
   * A value that differs from it is an edit even before MathLive's input event,
   * which can arrive after a quick Enter.
   */
  loaded: string;
  /** How the editor was left, said with FORMULA_CLOSED when it closes. */
  closedBy: FormulaClosed["by"];
}

let session: Session | null = null;

let macroTable: Promise<Readonly<Record<string, unknown>>> | null = null;
/** The forest's math macros as MathLive's macro table (src/build/editor-macros.ts). */
export const loadMacros = (): Promise<Readonly<Record<string, unknown>>> => {
  // Bounded: a request that never settles would otherwise stay cached and hold every formula editor.
  macroTable ??= fetch("/__dev/math-macros.json", { signal: AbortSignal.timeout(10_000) })
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<Record<string, unknown>>;
    })
    .catch(() => {
      // Not kept: the next formula opened tries again.
      macroTable = null;
      return {};
    });
  return macroTable;
};

/** What is on the page for the current view. */
const surface = (s: Session): HTMLElement => s.view === "visual" && s.visual !== null ? s.visual : s.box.root;

const showError = (s: Session, message: string, detail?: string): void => {
  s.error?.remove();
  s.error = errorBox(message, detail);
  surface(s).after(s.error);
};

const close = (s: Session): void => {
  // Leave the session first: removing a focused field fires focusout, whose
  // handler would otherwise commit and close this same session again.
  if (session === s) session = null;
  s.bar.destroy();
  surface(s).remove();
  s.error?.remove();
  s.host.hidden = false;
  s.host.dispatchEvent(new CustomEvent<FormulaClosed>(FORMULA_CLOSED, { bubbles: true, detail: { by: s.closedBy } }));
};

const lock = (s: Session, on: boolean): void => {
  s.box.area.readOnly = on;
  if (s.visual === null) return;
  s.visual.readOnly = on;
  // MathLive's field keeps its read-only attribute after the property is cleared.
  if (!on) s.visual.removeAttribute("read-only");
};

const visualEdited = (s: Session): boolean => s.visual !== null && (s.dirty || s.visual.value !== s.loaded);

/** The text between a math formula's braces as it would be written now. */
const innerOf = (s: Session, base: MathSource): string => {
  if (s.view !== "visual" || s.visual === null) return s.box.area.value;
  // MathLive re-serialises the whole formula; keep the author's text wherever
  // the edit did not reach.
  const body = visualEdited(s) ? mergeTexEdit(base.body, s.visual.value) : base.body;
  return `${base.lead}${body}${base.trail}`;
};

/** The replacement text for the span, or a reason it cannot be written. */
const replacementOf = (s: Session): { text: string } | { problem: string } | null => {
  if (s.base === null) {
    const text = s.box.area.value;
    return text === s.original ? null : { text };
  }
  const inner = innerOf(s, s.base);
  const text = `${s.base.open}${inner}}`;
  if (text === s.original) return null;
  const problem = mathSourceProblem(inner);
  return problem === null ? { text } : { problem };
};

const commit = async (s: Session): Promise<void> => {
  if (s.saving) return;
  const next = replacementOf(s);
  if (next === null) { close(s); return; }
  if ("problem" in next) { showError(s, `Not written: ${next.problem}.`); return; }

  // Done at once: the new formula stays shown, read-only, until the rebuild's swap
  // brings it rendered; the write goes in the background, in order with the
  // file's other writes (and the reload waits for it).
  lock(s, true);
  s.error?.remove();
  s.bar.hide();
  if (session === s) session = null;
  await writeInBackground(s, next.text);
};

/**
 * Write `text` over the formula's source. On failure the editor opens again on
 * what was typed, with the reason inline (Escape leaves it as it was), or, when
 * another formula is open by then, with a notice offering Retry and Revert.
 */
/** The forest's macros as KaTeX takes them (`\name` → its body with #1…), from the editor's MathLive table. */
const katexMacros = async (): Promise<Record<string, string>> =>
  Object.fromEntries(Object.entries(await loadMacros()).flatMap(([name, macro]) => {
    const def: unknown = typeof macro === "string" ? macro : (macro as { def?: unknown } | null)?.def;
    return typeof def === "string" ? [[`\\${name}`, def]] : [];
  }));

/**
 * Draw `text` (the formula's source, just written) into its host as the build
 * would (katexOptions), so the page is finished without a rebuild: the field
 * goes, the host shows the formula with the span the write gave it, and the
 * paragraph around it opens again at once. KaTeX gets the forest's macros,
 * which forester would have expanded; a formula it cannot draw that way keeps
 * the field shown, read-only, until the rebuild brings the real one. True when drawn.
 */
const drawWritten = async (s: Session, text: string): Promise<boolean> => {
  const math = parseMathSource(text);
  if (math === null || !s.host.isConnected) return false;
  const html = katex.renderToString(math.body, katexOptions(s.host.dataset["display"] === "block", await katexMacros()));
  if (html.includes("katex-error") || session === s) return false;
  // KaTeX's own markup, its trust limited to \htmlData (data-* only) as at build time, where the same HTML goes in raw.
  s.host.innerHTML = html;
  close(s);
  return true;
};

const writeInBackground = async (s: Session, text: string): Promise<void> => {
  s.saving = true;
  surface(s).setAttribute("aria-busy", "true");
  const result = await enqueueWrite(s.span.file, () => writeSource(s.host, s.span, s.original, text), (r) => r.ok);
  s.saving = false;
  surface(s).removeAttribute("aria-busy");
  if (result.ok) {
    confirmWrite(surface(s));
    if (await drawWritten(s, text)) confirmWrite(s.host);
    return;
  }
  if (session === null && surface(s).isConnected) {
    session = s;
    lock(s, false);
    s.bar.show(() => surface(s));
    showError(s, result.message, result.detail);
    return;
  }
  const box = notice(`Not written: ${result.message}`, [
    ["Retry", () => { box.remove(); void writeInBackground(s, text); }],
    ["Revert", () => { box.remove(); close(s); }],
  ]);
  surface(s).after(box);
};

/** The formula's text between its braces, split into the spacing around the TeX and the TeX. */
const splitInner = (open: string, inner: string): MathSource | null => parseMathSource(`${open}${inner}}`);

/** Bring what the author typed in the view being left to the one being entered. */
const carryOver = (s: Session, to: MathView): string | null => {
  const base = s.base;
  if (base === null || s.visual === null) return null;
  if (s.view === "visual") {
    // The edit so far, as it would be written; the field then starts from it.
    const inner = innerOf(s, base);
    s.base = splitInner(base.open, inner) ?? base;
    s.loaded = s.visual.value;
    s.dirty = false;
    s.box.setText(inner);
    return null;
  }
  if (to !== "visual") return null;
  const inner = s.box.area.value;
  if (inner === `${base.lead}${base.body}${base.trail}`) return null;
  const problem = mathSourceProblem(inner);
  const parsed = problem === null ? splitInner(base.open, inner) : null;
  if (parsed === null) return problem ?? "the TeX does not close its braces";
  s.base = parsed;
  s.visual.value = parsed.body;
  s.loaded = s.visual.value;
  s.dirty = false;
  return null;
};

const focusSurface = (s: Session): void => {
  if (s.view === "visual" && s.visual !== null) s.visual.focus();
  else s.box.area.focus();
};

/** Show `view`, keeping the edit: the TeX goes from the view being left to the one being entered. */
const setView = (s: Session, view: MathView): void => {
  if (view === s.view || s.saving) return;
  const refusal = carryOver(s, view);
  if (refusal !== null) { showError(s, `Not shown as a formula: ${refusal}.`); return; }
  s.switching = true;
  const from = surface(s);
  s.view = view;
  s.box.setWhitespace(view === "whitespace");
  const to = surface(s);
  if (to !== from) from.replaceWith(to);
  if (s.error !== null) { s.error.remove(); s.error = null; }
  s.bar.select(view);
  s.bar.show(() => surface(s));
  focusSurface(s);
  // A field put back after a value was set on it takes the focus once MathLive has mounted it again.
  requestAnimationFrame(() => {
    if (s.view === view && !surface(s).matches(":focus-within") && surface(s).isConnected) focusSurface(s);
  });
  // The focus leaving the replaced field is reported after this task, not in it.
  setTimeout(() => { s.switching = false; }, 0);
};

const cycleView = (s: Session): void => {
  const order = viewsOf(s);
  setView(s, order[(order.indexOf(s.view) + 1) % order.length]!);
};

const viewsOf = (s: Session): readonly MathView[] => s.visual === null ? ["source", "whitespace"] : ["visual", "source", "whitespace"];

const wireKeys = (s: Session, target: HTMLElement, commitOnEnter: (e: KeyboardEvent) => boolean): void => {
  target.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); s.closedBy = "key"; close(s); }
    else if (pressed(e, "math-view")) { e.preventDefault(); e.stopPropagation(); cycleView(s); }
    else if (e.key === "Enter" && commitOnEnter(e)) { e.preventDefault(); e.stopPropagation(); s.closedBy = "key"; void commit(s); }
  }, { capture: true });
  target.addEventListener("focusout", (e) => {
    if (s.switching) return;
    const to = e.relatedTarget;
    if (to instanceof Node && (target.contains(to) || s.bar.root.contains(to) || (s.error?.contains(to) ?? false))) return;
    if (session === s) { s.closedBy = "blur"; void commit(s); }
  });
};

const openEditor = (host: HTMLElement): Promise<void> => whileOpening(async () => {
  const span = spanOf(host);
  if (span === null) return;
  const text = await readSource(span);
  // Replaced while reading (a swap that was already fetching), or another editor opened meanwhile.
  if (text === null || !host.isConnected || session !== null) return;
  const display = host.dataset["display"] === "block" ? "block" : "inline";
  const math = parseMathSource(text);

  // Math a macro call produced has no visual view: the call is the author's text, so edit that.
  const visual = math === null ? null : new MathfieldElement();
  const view: MathView = visual === null ? "source" : "visual";
  const box = createSourceBox(display, math === null ? text : `${math.lead}${math.body}${math.trail}`);
  const pick = (v: MathView): void => { if (session !== null) setView(session, v); };
  const bar = createViewBar(visual === null ? ["source", "whitespace"] : ["visual", "source", "whitespace"], pick, `Cycle the views with ${bindings()["math-view"]}`);
  const s: Session = { host, span, original: text, visual, box, bar, base: math, view, switching: false, error: null, saving: false, dirty: false, loaded: text, closedBy: "blur" };
  session = s;
  host.hidden = true;
  markSurface(box.root, "editor");
  if (visual !== null) {
    markSurface(visual, "editor");
    visual.className = "dev-source-math";
    visual.dataset["display"] = display;
  }
  host.after(surface(s));
  bar.select(view);
  bar.show(() => surface(s));
  if (visual !== null && math !== null) {
    // MathLive's macro table and value can only be set once it is mounted.
    const macros = await loadMacros();
    visual.macros = { ...visual.macros, ...macros } as typeof visual.macros;
    visual.value = math.body;
    s.loaded = visual.value;
    adoptFieldStyles(visual);
    wordKeys(visual);
    systemKeyboard(visual);
    visual.addEventListener("input", () => { s.dirty = true; });
    wireKeys(s, visual, (e) => !e.shiftKey);
  }
  wireKeys(s, box.area, (e) => e.ctrlKey || e.metaKey);
  focusSurface(s);
});

const hostAt = (target: Element): HTMLElement | null => {
  const host = target.closest<HTMLElement>("span.tex-src[data-src]");
  return host === null || host.hidden ? null : host;
};

const edit = (host: HTMLElement): void => {
  const previous = session;
  void (async () => {
    if (previous !== null) await commit(previous);
    if (session === null) await openEditor(host);
  })();
};

// A link a click on one of its formulas will follow, unless a second click edits the formula first.
let pendingFollow: { readonly timer: ReturnType<typeof setTimeout>; readonly anchor: HTMLAnchorElement } | null = null;
let following = false;
let swallowUntil = 0;

const cancelFollow = (): boolean => {
  if (pendingFollow === null) return false;
  clearTimeout(pendingFollow.timer);
  pendingFollow = null;
  return true;
};

const follow = (anchor: HTMLAnchorElement): void => {
  pendingFollow = {
    anchor,
    timer: setTimeout(() => {
      pendingFollow = null;
      if (!anchor.isConnected) return;
      following = true;
      try { anchor.click(); } finally { following = false; }
    }, DOUBLE_TAP_MS),
  };
};

/** A click inside the open field is the editor's, even where the field sits in a link. */
const inField = (target: Element): boolean => target.closest("math-field.dev-source-math, textarea.dev-source-text") !== null;

const onClick = (e: MouseEvent): void => {
  if (!(e.target instanceof Element) || e.button !== 0 || following) return;
  if (inField(e.target) && e.target.closest("a[href]") !== null) { e.preventDefault(); return; }
  const host = hostAt(e.target);
  if (host === null) return;
  const anchor = host.closest<HTMLAnchorElement>("a[href]");
  if (anchor === null) {
    // A tap on a formula is left to the page (a symbol's note); a double tap edits.
    if (lastPointerWasTouch()) return;
    if (!(window.getSelection()?.isCollapsed ?? true)) return; // selecting text, not editing
    e.preventDefault();
    e.stopPropagation();
    edit(host);
    return;
  }
  // Inside a link a click follows it, which would leave the page before a double click could edit.
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; // the browser's own: a new tab or window, a download
  if (!(window.getSelection()?.isCollapsed ?? true)) return;
  e.preventDefault();
  if (performance.now() < swallowUntil) return; // the click that follows a double tap which already edited
  if (cancelFollow()) { e.stopPropagation(); edit(host); return; }
  follow(anchor);
};

const onDoubleTapped = (target: Element): boolean => {
  const host = hostAt(target);
  if (host === null || session?.host === host) return false;
  // The first tap opened the symbol's note over the formula; the editor replaces it.
  document.querySelector(".symref-preview.is-open")?.classList.remove("is-open");
  if (cancelFollow()) swallowUntil = performance.now() + SWALLOW_MS;
  edit(host);
  return true;
};

export const initMathEditor = (): void => {
  addStyles(CSS);
  addStyles(VIEWS_CSS);
  document.addEventListener("click", onClick, { capture: true });
  onDoubleTap(onDoubleTapped);
  registerBusy(() => session !== null);
  registerOpener((el) => {
    const host = hostAt(el);
    if (host === null) return false;
    edit(host);
    return true;
  }, (el) => hostAt(el) !== null);
};
