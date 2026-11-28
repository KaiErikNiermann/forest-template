/*
 * In-page math editing.
 *
 * Click a formula (`span.tex-src`), or on a touch screen double-tap it (a
 * tap there reads: a symbol shows its note, taps.ts). If its source is a literal `#{…}` or
 * `##{…}`, it becomes a MathLive field holding the TeX as written, the forest's
 * math macros included (/__dev/math-macros.json), so `\baire` stays `\baire`.
 * If the formula came from a macro call, the call itself opens as text, since
 * that is what the author wrote. Enter or clicking away writes the edit back;
 * Escape cancels; a field nobody typed in writes nothing.
 */

import { MathfieldElement } from "mathlive";
import {
  formatMathSource,
  mathSourceProblem,
  mergeTexEdit,
  parseMathSource,
  type MathSource,
  type SourceSpan,
} from "../../build/source-span";
import { addStyles, confirmWrite, errorBox, readSource, registerBusy, registerOpener, spanOf, whileOpening, writeSource } from "./core";
import { lastPointerWasTouch, onDoubleTap } from "./taps";

// The page already loads KaTeX's fonts, which are the ones MathLive draws with;
// with them present it loads nothing, and it has no sounds to play.
MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;

const CSS = String.raw`
math-field.dev-source-math {
  /* No tint on text runs (\texttt, \text) or the structure holding the caret: the formula reads as on the page. */
  --highlight-text: transparent; --text-highlight-background-color: transparent; --contains-highlight-background-color: transparent;
  display: inline-block;
  font-size: 1.15em; /* .katex's size in theme/katex.min.css, so the formula does not jump */
  border-radius: var(--radius-md, 4px);
  background: var(--bg-color, #fff); color: var(--text-color, #1b1b21);
}
/* An inline field takes the formula's place in its line without making the
   line taller (measured on 0008: the line grew 15 px with MathLive's own
   padding and line height; 0 px with these). The frame is an outline, which
   takes no space; baseline alignment keeps the formula where the text expects. */
math-field.dev-source-math[data-display="inline"] {
  padding: 0 1px; min-inline-size: 1ch; line-height: 1; vertical-align: baseline;
  border: 0; /* MathLive's own default border, which would add 2px */
  outline: 1px solid var(--link-color, #174d8b);
}
math-field.dev-source-math[data-display="inline"]::part(container),
math-field.dev-source-math[data-display="inline"]::part(content) { padding: 0; line-height: 1; }
math-field.dev-source-math[data-display="block"] {
  display: block; margin-block: 1.15em; padding: 0.8em 1em;
  border: 1px solid var(--link-color, #174d8b);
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

type Editor =
  | { readonly kind: "math"; readonly field: MathfieldElement; readonly math: MathSource }
  | { readonly kind: "text"; readonly field: HTMLTextAreaElement };

interface Session {
  readonly host: HTMLElement;
  readonly span: SourceSpan;
  /** The source bytes as read when the editor opened: what the write expects. */
  readonly original: string;
  readonly editor: Editor;
  error: HTMLElement | null;
  saving: boolean;
  /**
   * Whether the author changed anything. A math field cannot be compared with
   * the source text: with the macro table loaded MathLive re-serialises at
   * once (`\baire \cup x` comes back as `\baire\cup x`), and writing that
   * on blur would rewrite a formula nobody touched.
   */
  dirty: boolean;
  /**
   * The field's value as loaded (MathLive's own serialisation of the formula).
   * A value that differs from it is an edit even before MathLive's input event,
   * which can arrive after a quick Enter.
   */
  loaded: string;
}

let session: Session | null = null;

let macroTable: Promise<Readonly<Record<string, unknown>>> | null = null;
/** The forest's math macros as MathLive's macro table (scripts/build/editor-macros.ts). */
export const loadMacros = (): Promise<Readonly<Record<string, unknown>>> => {
  macroTable ??= fetch("/__dev/math-macros.json")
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

const showError = (s: Session, message: string, detail?: string): void => {
  s.error?.remove();
  s.error = errorBox(message, detail);
  s.editor.field.after(s.error);
};

const close = (s: Session): void => {
  // Leave the session first: removing a focused field fires focusout, whose
  // handler would otherwise commit and close this same session again.
  if (session === s) session = null;
  s.editor.field.remove();
  s.error?.remove();
  s.host.hidden = false;
};

const edited = (s: Session): boolean => s.dirty || s.editor.field.value !== s.loaded;

/** The replacement text for the span, or a reason it cannot be written. */
const replacementOf = (s: Session): { text: string } | { problem: string } | null => {
  if (s.editor.kind === "text") {
    const text = s.editor.field.value;
    return !edited(s) || text === s.original ? null : { text };
  }
  if (!edited(s)) return null;
  // MathLive re-serialises the whole formula; keep the author's text wherever
  // the edit did not reach.
  const body = mergeTexEdit(s.editor.math.body, s.editor.field.value);
  const problem = mathSourceProblem(body);
  return problem === null ? { text: formatMathSource(s.editor.math, body) } : { problem };
};

const commit = async (s: Session): Promise<void> => {
  if (s.saving) return;
  const next = replacementOf(s);
  if (next === null) { close(s); return; }
  if ("problem" in next) { showError(s, `Not written: ${next.problem}.`); return; }

  s.saving = true;
  s.editor.field.setAttribute("aria-busy", "true");
  try {
    const result = await writeSource(s.host, s.span, s.original, next.text);
    if (!result.ok) { showError(s, result.message, result.detail); return; }
    // Keep showing the new formula until the rebuild reloads the page.
    s.editor.field.readOnly = true;
    confirmWrite(s.editor.field);
    s.error?.remove();
    if (session === s) session = null;
  } finally {
    s.saving = false;
    s.editor.field.removeAttribute("aria-busy");
  }
};

const wireKeys = (s: Session, target: HTMLElement, commitOnEnter: (e: KeyboardEvent) => boolean): void => {
  target.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(s); }
    else if (e.key === "Enter" && commitOnEnter(e)) { e.preventDefault(); e.stopPropagation(); void commit(s); }
  }, { capture: true });
  target.addEventListener("focusout", (e) => {
    const to = e.relatedTarget;
    if (to instanceof Node && (target.contains(to) || (s.error?.contains(to) ?? false))) return;
    if (session === s) void commit(s);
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

  let editor: Editor;
  if (math === null) {
    // Math a macro call produced: the call is the author's text, so edit that.
    const field = document.createElement("textarea");
    field.className = "dev-source-text";
    field.dataset["display"] = display;
    field.value = text;
    field.spellcheck = false;
    if (display === "inline" && !text.includes("\n")) {
      field.rows = 1;
      field.cols = Math.max(text.length + 2, 8);
    }
    editor = { kind: "text", field };
  } else {
    const field = new MathfieldElement();
    field.className = "dev-source-math";
    field.dataset["display"] = display;
    editor = { kind: "math", field, math };
  }
  const s: Session = { host, span, original: text, editor, error: null, saving: false, dirty: false, loaded: text };
  session = s;
  host.hidden = true;
  host.after(editor.field);
  if (editor.kind === "math") {
    // MathLive's macro table and value can only be set once it is mounted.
    const macros = await loadMacros();
    editor.field.macros = { ...editor.field.macros, ...macros } as typeof editor.field.macros;
    editor.field.value = editor.math.body;
    s.loaded = editor.field.value;
    adoptFieldStyles(editor.field);
    wordKeys(editor.field);
  }
  editor.field.addEventListener("input", () => { s.dirty = true; });
  wireKeys(s, editor.field, (e) => editor.kind === "math" ? !e.shiftKey : e.ctrlKey || e.metaKey);
  editor.field.focus();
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

const onClick = (e: MouseEvent): void => {
  // A tap on a formula is left to the page (a symbol's note); a double tap edits.
  if (!(e.target instanceof Element) || e.button !== 0 || lastPointerWasTouch()) return;
  const host = hostAt(e.target);
  if (host === null) return;
  if (!(window.getSelection()?.isCollapsed ?? true)) return; // selecting text, not editing
  e.preventDefault();
  e.stopPropagation();
  edit(host);
};

const onDoubleTapped = (target: Element): boolean => {
  const host = hostAt(target);
  if (host === null || session?.host === host) return false;
  // The first tap opened the symbol's note over the formula; the editor replaces it.
  document.querySelector(".symref-preview.is-open")?.classList.remove("is-open");
  edit(host);
  return true;
};

export const initMathEditor = (): void => {
  addStyles(CSS);
  document.addEventListener("click", onClick, { capture: true });
  onDoubleTap(onDoubleTapped);
  registerBusy(() => session !== null);
  registerOpener((el) => {
    const host = hostAt(el);
    if (host === null) return false;
    edit(host);
    return true;
  });
};
