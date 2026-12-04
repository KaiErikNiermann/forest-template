/*
 * In-page editing of a drawing LaTeX makes (TASK-17): `\texfig`, `\ltexfig`,
 * `\algo`, `\align` and `\texmath`, and with Alt held `\infrule` and a
 * tikz-cd figure too, which have visual editors of their own.
 *
 * Double-click (or, on a touch screen, double-tap) one: it is replaced by the
 * call's source in a monospace field beside a preview. Each pause in typing
 * compiles the source on the dev server (/__dev/tex-preview, src/build/
 * tex-preview.ts: the same macros, preamble, `latex` and `dvisvgm` as the
 * build) and shows the drawing it makes; a compile that fails shows TeX's
 * message under the field and keeps the last drawing that worked, dimmed.
 *
 * Shift+Enter, Ctrl+Enter or the check writes the call back (only the bytes
 * that changed, like a code block) and shows the preview in the page at once,
 * until the rebuild brings the real drawing. A source that does not compile is
 * not written. Escape or the cross puts the page back as it was. Clicking away
 * does neither: a compile takes a moment, and half-typed LaTeX is not worth
 * saving.
 */

import { GLYPHS, lucide } from "../icons";
import { parseTexCall, type TexMacro } from "../../build/tex-source";
import { formatSourceSpan } from "../../build/source-span";
import { bindings, pressed } from "../hotkeys";
import { pageBehindFile } from "./blocks";
import { addStyles, errorBox, onContentSwapped, readSource, registerBusy, spanOf, whileOpening, writeEdit } from "./core";
import { enqueueWrite, notice, settled } from "./pending";
import { lastPointerWasTouch, onDoubleTap } from "./taps";

const FIGURE = "figure.tex-figure[data-src]";
const BLOCK = "span.tex-block[data-src]";
/** After the last keystroke, how long before the source is compiled. */
const COMPILE_DELAY_MS = 400;
const COMPILE_TIMEOUT_MS = 120_000;
/** Drawings this editor opens on a plain double-click: figures (a tikz-cd one is quiver's) and the math blocks no other editor takes. */
const PLAIN_BLOCKS: ReadonlySet<TexMacro> = new Set(["align", "texmath"]);

const CSS = String.raw`
.dev-tex-editor {
  display: flex; flex-direction: column; gap: 4px; margin-block: 1em; padding: 6px; box-sizing: border-box;
  border: 1px solid var(--link-color, #174d8b); border-radius: var(--radius-lg, 6px);
  background: var(--surface-color, #f4f4f6); color: var(--text-color, #1b1b21);
}
.dev-tex-bar { display: flex; align-items: center; gap: 4px; font: 0.8125rem/1.45 var(--font-ui, system-ui, sans-serif); }
.dev-tex-status { flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0.75; }
.dev-tex-bar button {
  display: inline-flex; align-items: center; justify-content: center; flex: none; inline-size: 28px; block-size: 28px; padding: 0;
  border: 0; border-radius: var(--radius-md, 4px); background: transparent; color: inherit; cursor: pointer;
}
.dev-tex-bar button:hover { background: var(--surface-hover, rgb(0 100 255 / 0.06)); }
.dev-tex-bar button:focus-visible { outline: 2px solid var(--link-color, #174d8b); outline-offset: 1px; }
.dev-tex-bar svg { inline-size: 16px; block-size: 16px; flex: none; }
.dev-tex-editor[aria-busy="true"] .dev-tex-status svg { animation: dev-tex-spin 0.9s linear infinite; }
@keyframes dev-tex-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dev-tex-editor[aria-busy="true"] .dev-tex-status svg { animation: none; } }
.dev-tex-panes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 6px; align-items: start; }
.dev-tex-text {
  display: block; inline-size: 100%; box-sizing: border-box; block-size: var(--dev-tex-height, auto); min-block-size: 6lh; max-block-size: 70vh;
  margin: 0; padding: 0.6em 0.8em; resize: none; overflow: auto; tab-size: 2; white-space: pre;
  font-family: var(--code-font-stack, ui-monospace, monospace); font-size: 0.9rem; line-height: 1.55; font-variant-ligatures: none;
  border: var(--border-hairline, 1px solid #c8c8d0); border-radius: var(--radius-md, 4px); background: var(--bg-color, #fff); color: var(--text-color, #1b1b21);
}
.dev-tex-preview {
  display: flex; justify-content: center; align-items: center; min-block-size: 6lh; padding: 6px; overflow: auto; box-sizing: border-box;
  border: var(--border-hairline, 1px solid #c8c8d0); border-radius: var(--radius-md, 4px); background: var(--bg-color, #fff);
}
.dev-tex-preview img { display: block; max-inline-size: 100%; block-size: auto; }
.dev-tex-editor .dev-source-error { white-space: pre-line; }
.dev-tex-preview[data-stale] img { opacity: 0.4; }
`;

interface Session {
  readonly host: HTMLElement;
  readonly box: HTMLElement;
  readonly field: HTMLTextAreaElement;
  readonly preview: HTMLElement;
  readonly status: HTMLElement;
  /** The call as read when the editor opened: what a write expects. */
  readonly original: string;
  readonly file: string;
  error: HTMLElement | null;
  /** The source the shown drawing was compiled from, and whether that compile worked. */
  compiled: { readonly call: string; readonly ok: boolean; readonly url: string | null } | null;
  /** The compile in flight, if any. */
  running: { readonly call: string; readonly done: Promise<void> } | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** Each compile's turn: an answer for an earlier source is dropped. */
  turn: number;
  saving: boolean;
}

let session: Session | null = null;
let writing = 0;

const drawingOf = (host: HTMLElement): HTMLImageElement | null => host.querySelector<HTMLImageElement>("img.tex-diagram");

const button = (glyph: keyof typeof GLYPHS, label: string): HTMLButtonElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.innerHTML = lucide(GLYPHS[glyph]);
  b.setAttribute("aria-label", label);
  b.title = label;
  return b;
};

const fitHeight = (field: HTMLTextAreaElement): void => {
  field.style.removeProperty("--dev-tex-height");
  const borders = field.offsetHeight - field.clientHeight;
  field.style.setProperty("--dev-tex-height", `${field.scrollHeight + borders}px`);
};

const setStatus = (s: Session, text: string, busy: boolean): void => {
  s.box.setAttribute("aria-busy", String(busy));
  s.status.replaceChildren(...(busy ? [svgOf(GLYPHS["loader-circle"])] : []), document.createTextNode(text));
};

const svgOf = (glyph: string): Node => {
  const holder = document.createElement("span");
  holder.innerHTML = lucide(glyph, 12);
  holder.style.display = "inline-flex";
  holder.style.marginInlineEnd = "4px";
  return holder;
};

const showError = (s: Session, message: string, detail?: string): void => {
  s.error?.remove();
  s.error = errorBox(message, detail);
  s.box.append(s.error);
};

const clearError = (s: Session): void => {
  s.error?.remove();
  s.error = null;
};

const showDrawing = (s: Session, url: string): void => {
  let img = s.preview.querySelector("img");
  if (img === null) {
    img = document.createElement("img");
    img.alt = "Preview";
    s.preview.replaceChildren(img);
  }
  img.src = url;
};

interface PreviewReply { ok: boolean; svg?: string; ms?: number; cached?: boolean; message?: string; log?: string; reason?: string }

const requestPreview = async (s: Session, call: string): Promise<PreviewReply> => {
  const span = spanOf(s.host);
  if (span === null) return { ok: false, message: "the drawing no longer names its source" };
  const response = await fetch("/__dev/tex-preview", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forester-Dev-Token": window.__devToken ?? "" },
    body: JSON.stringify({ src: formatSourceSpan(span), call }),
    signal: AbortSignal.timeout(COMPILE_TIMEOUT_MS),
  });
  const reply = await response.json() as PreviewReply;
  return response.ok ? reply : { ok: false, message: `the preview was refused (${reply.reason ?? response.status})` };
};

/** Compile the field's source and show what it makes. Resolves when that is done (or when a later source took over). */
const compileNow = (s: Session): Promise<void> => {
  if (s.timer !== null) { clearTimeout(s.timer); s.timer = null; }
  const call = s.field.value;
  if (s.running?.call === call) return s.running.done;
  if (s.compiled?.call === call) return Promise.resolve();
  s.turn += 1;
  const turn = s.turn;
  setStatus(s, "Compiling", true);
  const done = (async () => {
    let reply: PreviewReply;
    try {
      reply = parseTexCall(call) === null
        ? { ok: false, message: String.raw`the text is not one \texfig, \align, … call (a { or } is unbalanced, or the macro name changed)` }
        : await requestPreview(s, call);
    } catch (error: unknown) {
      reply = { ok: false, message: "the preview could not be made", log: error instanceof Error ? error.message : String(error) };
    }
    if (turn !== s.turn || session !== s) return;
    s.running = null;
    if (reply.ok && reply.svg !== undefined) {
      const url = URL.createObjectURL(new Blob([reply.svg], { type: "image/svg+xml" }));
      if (s.compiled?.url) URL.revokeObjectURL(s.compiled.url);
      s.compiled = { call, ok: true, url };
      delete s.preview.dataset.stale;
      clearError(s);
      showDrawing(s, url);
      setStatus(s, `${reply.cached === true ? "Cached" : "Compiled"} in ${((reply.ms ?? 0) / 1000).toFixed(1)} s`, false);
      return;
    }
    s.compiled = { call, ok: false, url: s.compiled?.url ?? null };
    s.preview.dataset.stale = "";
    setStatus(s, "Does not compile", false);
    showError(s, reply.message ?? "The source does not compile.", reply.log);
  })();
  s.running = { call, done };
  return done;
};

const scheduleCompile = (s: Session): void => {
  if (s.timer !== null) clearTimeout(s.timer);
  s.timer = setTimeout(() => { void compileNow(s); }, COMPILE_DELAY_MS);
  // A pause is when the compile starts; until then the shown drawing is of an older source.
  if (s.field.value !== s.compiled?.call) s.preview.dataset.stale = "";
};

const close = (s: Session): void => {
  if (session === s) session = null;
  if (s.timer !== null) clearTimeout(s.timer);
  s.turn += 1;
  s.box.remove();
  s.host.hidden = false;
};

const releaseUrl = (s: Session): void => {
  if (s.compiled?.url) URL.revokeObjectURL(s.compiled.url);
};

const writeInBackground = async (s: Session, call: string, previous: string | null): Promise<void> => {
  writing += 1;
  try {
    const result = await enqueueWrite(s.file, () => writeEdit(s.host, s.original, call), (r) => r.ok && r.changed);
    if (result.ok) return;
    const box = notice(`Not saved: ${result.message}`, [
      ["Retry", () => { box.remove(); void writeInBackground(s, call, previous); }],
      ["Revert", () => { box.remove(); const img = drawingOf(s.host); if (img !== null && previous !== null) img.src = previous; }],
    ]);
    s.host.after(box);
  } finally {
    writing -= 1;
  }
};

const save = async (s: Session): Promise<void> => {
  if (s.saving) return;
  const call = s.field.value;
  if (call === s.original) { close(s); releaseUrl(s); return; }
  s.saving = true;
  try {
    await compileNow(s);
    if (session !== s) return;
    if (s.compiled?.call !== call || !s.compiled.ok || s.compiled.url === null) {
      showError(s, "Not saved: the source does not compile.", s.error?.querySelector("pre")?.textContent ?? undefined);
      return;
    }
    const img = drawingOf(s.host);
    const previous = img?.getAttribute("src") ?? null;
    // The page shows the new drawing now; the rebuild replaces it with the real one.
    if (img !== null) img.src = s.compiled.url;
    close(s);
    await writeInBackground(s, call, previous);
  } finally {
    s.saving = false;
  }
};

const wireKeys = (s: Session): void => {
  s.box.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(s); releaseUrl(s); return; }
    if (pressed(e, "save-text", bindings()) || ((e.ctrlKey || e.metaKey) && e.key === "Enter")) {
      e.preventDefault();
      e.stopPropagation();
      void save(s);
    }
  }, { capture: true });
  // A double-click here picks a word; it is not the page's.
  s.box.addEventListener("dblclick", (e) => { e.stopPropagation(); });
  s.field.addEventListener("input", () => { fitHeight(s.field); scheduleCompile(s); });
};

const fail = (host: HTMLElement, message: string): void => {
  if (host.nextElementSibling?.matches(".dev-source-error") === true) host.nextElementSibling.remove();
  const box = errorBox(`Cannot edit here: ${message}.`);
  box.addEventListener("click", () => { box.remove(); });
  host.after(box);
};

const openEditor = (host: HTMLElement): Promise<void> => whileOpening(async () => {
  if (pageBehindFile()) { fail(host, "the page is catching up with an edit: open it again once it has rebuilt"); return; }
  const first = spanOf(host);
  if (first === null) return;
  await settled(first.file);
  const span = spanOf(host);
  if (span === null) return;
  const text = await readSource(span);
  if (text === null || !host.isConnected || session !== null) return;
  if (parseTexCall(text) === null) { fail(host, String.raw`only one LaTeX call (\texfig, \align, …) can be edited here`); return; }

  const field = document.createElement("textarea");
  field.className = "dev-tex-text";
  field.value = text;
  field.spellcheck = false;
  field.setAttribute("aria-label", "LaTeX source");
  field.setAttribute("autocapitalize", "off");
  field.setAttribute("autocomplete", "off");
  const preview = document.createElement("div");
  preview.className = "dev-tex-preview";
  const current = drawingOf(host);
  if (current !== null) {
    const img = document.createElement("img");
    img.alt = "Preview";
    img.src = current.currentSrc === "" ? current.src : current.currentSrc;
    preview.append(img);
  }
  const status = document.createElement("span");
  status.className = "dev-tex-status";
  status.setAttribute("aria-live", "polite");
  const saveButton = button("check", `Save to the tree (${bindings()["save-text"]})`);
  const cancelButton = button("x", "Close without saving (Esc)");
  const bar = document.createElement("div");
  bar.className = "dev-tex-bar";
  bar.append(status, saveButton, cancelButton);
  const panes = document.createElement("div");
  panes.className = "dev-tex-panes";
  panes.append(field, preview);
  const box = document.createElement("div");
  box.className = "dev-tex-editor";
  box.append(bar, panes);

  const s: Session = {
    host, box, field, preview, status, original: text, file: span.file,
    error: null, compiled: { call: text, ok: true, url: null }, running: null, timer: null, turn: 0, saving: false,
  };
  session = s;
  window.getSelection()?.removeAllRanges();
  host.hidden = true;
  host.after(box);
  wireKeys(s);
  saveButton.addEventListener("click", () => { void save(s); });
  cancelButton.addEventListener("click", () => { close(s); releaseUrl(s); });
  setStatus(s, `${bindings()["save-text"]} saves, Esc cancels`, false);
  fitHeight(field);
  field.focus();
  field.setSelectionRange(0, 0);
});

/** The macro of each LaTeX drawing on the page, set as `data-tex-edit` once its source is read. */
const markDrawings = async (): Promise<void> => {
  const hosts = [...document.querySelectorAll<HTMLElement>(`${FIGURE}, ${BLOCK}`)];
  await Promise.all(hosts.map(async (host) => {
    const span = spanOf(host);
    const text = span === null ? null : await readSource(span);
    const macro = text === null ? null : parseTexCall(text);
    if (macro === null) delete host.dataset.texEdit;
    else host.dataset["texEdit"] = macro;
  }));
};

/** The drawing a gesture on `target` opens: any marked one with Alt held, else the ones that have no editor of their own. */
const hostAt = (target: EventTarget | null, alt: boolean): HTMLElement | null => {
  const el = target instanceof Element ? target : null;
  if (el === null || el.closest(".dev-tex-editor, .dev-code-editor, .dev-rules, math-field") !== null) return null;
  const host = el.closest<HTMLElement>(`${FIGURE}, ${BLOCK}`);
  const macro = host?.dataset["texEdit"] as TexMacro | undefined;
  if (host === null || host.hidden || macro === undefined) return null;
  if (alt) return host;
  const isFigure = host.matches(FIGURE);
  return (isFigure && host.dataset["quiverEdit"] === undefined) || (!isFigure && PLAIN_BLOCKS.has(macro)) ? host : null;
};

const edit = (host: HTMLElement): void => {
  if (session === null) void openEditor(host);
};

export const initTexEditor = (): void => {
  addStyles(CSS);
  document.addEventListener("dblclick", (event) => {
    if (lastPointerWasTouch()) return;
    const host = hostAt(event.target, event.altKey);
    if (host === null) return;
    event.preventDefault();
    event.stopPropagation();
    edit(host);
  }, { capture: true });
  onDoubleTap((target) => {
    if (target.closest(".dev-tex-editor") !== null) return true;
    const host = hostAt(target, false);
    if (host === null) return false;
    edit(host);
    return true;
  });
  registerBusy(() => session !== null || writing > 0);
  void markDrawings();
  onContentSwapped(() => { void markDrawings(); });
};
