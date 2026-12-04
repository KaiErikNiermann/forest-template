/*
 * What every in-page source editor shares: reading the bytes behind a span,
 * writing an edit back, keeping the page's other spans current, the inline
 * error, and the busy gate the dev server's reload waits on.
 *
 * The routes are server.ts's /__dev/source and /__dev/source-edit; the span
 * arithmetic is src/build/source-span.ts.
 */

import { CONTENT_SWAPPED } from "../events";
import { writeSplice } from "../../build/prose/text-edit";
import { formatSourceSpan, parseSourceSpan, shiftSpan, type SourceSpan, type SpanEdit } from "../../build/source-span";
import { noteEdited, shiftEdited } from "./edited";
import { forgetView } from "./views";

declare global {
  interface Window {
    __devToken?: string;
    __sourceEdit?: {
      busy: () => boolean;
      /** Run `write` in the per-file queue of the page's edits (pending.ts), for writers in other bundles (the styling UI). */
      enqueue?: <T>(file: string, write: () => Promise<T>) => Promise<T>;
      /** Shift the page's spans past a write another bundle made (the styling UI's), as after the editor's own. */
      shift?: (edit: SpanEdit) => void;
    };
  }
}

const TOKEN_HEADER = "X-Forester-Dev-Token";
const devHeaders = (): Record<string, string> => ({ [TOKEN_HEADER]: window.__devToken ?? "" });

/** The span an element carries, or null. */
export const spanOf = (el: HTMLElement): SourceSpan | null => parseSourceSpan(el.dataset["src"] ?? "");

/** The source bytes a span names now, or null when the server will not give them. */
export const readSource = async (span: SourceSpan): Promise<string | null> => readText(`src=${encodeURIComponent(formatSourceSpan(span))}`);

/** The whole of `file` as it is now on disk, or null when it cannot be read. */
export const readFile = async (file: string): Promise<string | null> => readText(`file=${encodeURIComponent(file)}`);

/** How long a source read may take before it counts as unanswered, ms: an editor opening waits on it. */
const READ_TIMEOUT_MS = 10_000;

const readText = async (query: string): Promise<string | null> => {
  try {
    // Bounded: a dev server that stops answering would otherwise leave the editor opening forever.
    const response = await fetch(`/__dev/source?${query}`, { headers: devHeaders(), signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    if (!response.ok) return null;
    return (await response.json() as { text: string }).text;
  } catch {
    // Timed out or unreachable: as unanswered as a refused read, which the callers report.
    return null;
  }
};

/** A write that did not land; `stale` when the file no longer reads what it expected (changed elsewhere), as against refused or failed. */
export interface WriteFailure { readonly ok: false; readonly message: string; readonly detail?: string; readonly stale?: true }

export type WriteResult = { readonly ok: true } | WriteFailure;

/** Shift every span on the page past an edit; drop the ones it cut into. */
export const shiftPageSpans = (edit: SpanEdit, except?: HTMLElement): void => {
  for (const el of document.querySelectorAll<HTMLElement>("[data-src]")) {
    if (el === except) continue;
    const span = spanOf(el);
    if (span === null) continue;
    const moved = shiftSpan(span, edit);
    if (moved === null) delete el.dataset["src"];
    else el.dataset["src"] = formatSourceSpan(moved);
  }
  shiftEdited(edit);
};

/**
 * Replace the bytes `host`'s span names, if they still read `expected`. On
 * success `host` gets its new span and every other span on the page is shifted,
 * so a second edit works before the rebuild lands.
 */
export const writeSource = async (
  host: HTMLElement, span: SourceSpan, expected: string, replacement: string,
  /**
   * The bytes that really changed, when the write carries unchanged context around them (a text
   * write's few bytes each side): the page's spans shift by this instead, so an element whose
   * edge lies in that context (an \em right beside the typing) keeps its span.
   */
  changed?: SpanEdit,
): Promise<WriteResult> => {
  try {
    const response = await fetch("/__dev/source-edit", {
      method: "POST",
      headers: { ...devHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ src: formatSourceSpan(span), expected, replacement }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json() as { src?: string; edit?: SpanEdit; reason?: string; current?: string };
    if (!response.ok || body.src === undefined || body.edit === undefined) {
      const stale = body.reason === "stale" || body.reason === "out-of-range";
      const message = stale
        ? "The source changed since this page was built. Reload and try again."
        : `The write was refused (${body.reason ?? response.status}).`;
      const failure: WriteFailure = { ok: false, message, ...(stale ? { stale: true } : {}) };
      return body.current === undefined ? failure : { ...failure, detail: `Now in the file:\n${body.current}` };
    }
    host.dataset["src"] = body.src;
    shiftPageSpans(changed ?? body.edit, host);
    // Judged once its editor has closed: an element this write emptied out is removed (empty.ts).
    noteEdited(changed ?? body.edit);
    forgetView(span.file);
    return { ok: true };
  } catch (error: unknown) {
    return { ok: false, message: "The write failed.", detail: error instanceof Error ? error.message : String(error) };
  }
};

export type EditOutcome = { readonly ok: true; readonly changed: boolean } | WriteFailure;

/**
 * Write `next` over `original`, the bytes `el`'s span named when its editor opened, as the
 * smallest splice with a few bytes of context each side (a target the file shifted under is
 * refused, never written into). `el` keeps its own span, shifted with the rest of the page;
 * `changed` is false when nothing differs.
 */
export const writeEdit = async (el: HTMLElement, original: string, next: string): Promise<EditOutcome> => {
  const splice = writeSplice(original, next);
  if (splice === null) return { ok: true, changed: false };
  const live = spanOf(el);
  if (live === null) return { ok: false, message: "the block no longer names its source" };
  const target = { file: live.file, start: live.start + splice.start, end: live.start + splice.end };
  // A stand-in host: writeSource gives its host the edited span, while `el` keeps its own.
  const host = document.createElement("span");
  host.dataset["src"] = formatSourceSpan(target);
  const written = await writeSource(host, target, splice.expected, splice.text);
  if (!written.ok) return written;
  confirmWrite(el);
  return { ok: true, changed: true };
};

/**
 * Marks an element an editor puts into the page (a formula's field or source box, an error, a notice): it is
 * the editor's, not page content, so another editor mapping the block around it passes over it. Without it a
 * paragraph opened while a formula in it was being edited or saved took the formula's field for content with
 * no source and refused ("a math-field here names no source of its own", 0009, 2026-12-03).
 */
export const SURFACE_ATTR = "data-dev-surface";

/** The class of an editor's refusal (errorBox): what a recording keeps as the page's errors. */
export const ERROR_CLASS = "dev-source-error";

/** What an editor put in: a field it edits in ("editor"), or a message about an edit ("message"). */
export type SurfaceKind = "editor" | "message";

/** `el`, marked as an editor's surface (SURFACE_ATTR) of `kind`. */
export const markSurface = <T extends HTMLElement>(el: T, kind: SurfaceKind): T => {
  el.setAttribute(SURFACE_ATTR, kind);
  return el;
};

/** A field another editor is editing in, e.g. a formula's: the block around it is that editor's until it closes. */
export const LIVE_EDITOR = `[${SURFACE_ATTR}="editor"]`;

/** Whether `node` is an element an editor put into the page. */
export const isSurface = (node: Node): boolean => node instanceof HTMLElement && node.hasAttribute(SURFACE_ATTR);

/** An inline error: one line saying what failed, the rest behind "Details". */
export const errorBox = (message: string, detail?: string): HTMLElement => {
  const box = markSurface(document.createElement("span"), "message");
  box.className = ERROR_CLASS;
  box.setAttribute("role", "alert");
  box.textContent = message;
  if (detail !== undefined) {
    const more = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Details";
    const pre = document.createElement("pre");
    pre.textContent = detail;
    more.append(summary, pre);
    box.append(more);
  }
  return box;
};

/** Run `reset` after each in-place content swap (src/dev/events.ts). */
export const onContentSwapped = (reset: () => void): void => {
  window.addEventListener(CONTENT_SWAPPED, reset);
};

export const addStyles = (css: string): void => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
};

addStyles(`
.dev-source-error {
  display: block; margin-block: 4px; padding: 4px 8px;
  font: 0.8125rem/1.45 system-ui, sans-serif;
  border-radius: var(--radius-md, 4px); color: var(--text-color, #1b1b21);
  background: color-mix(in srgb, var(--danger-color, #b3261e) 12%, transparent);
}
.dev-source-error pre { margin: 4px 0 0; white-space: pre-wrap; font-size: 0.75rem; }
/* A write that landed: the element flashes a tint and an outline, then settles. */
.dev-source-saved { animation: dev-source-saved 0.9s ease-out; }
@keyframes dev-source-saved {
  from {
    background-color: color-mix(in srgb, var(--link-color, #174d8b) 18%, transparent);
    outline: 2px solid var(--link-color, #174d8b); outline-offset: 2px;
  }
  to { outline: 2px solid transparent; outline-offset: 2px; }
}
@media (prefers-reduced-motion: reduce) {
  .dev-source-saved { animation: none; outline: 2px solid var(--link-color, #174d8b); outline-offset: 2px; }
}
`);

const SAVED_MS = 900;

/**
 * Show on `el` that a write landed. Only ever called after the server confirmed
 * it; a failed write keeps its inline error instead. With reduced motion the
 * outline shows without animating, for the same time.
 */
export const confirmWrite = (el: HTMLElement): void => {
  // Removed and re-added a frame apart, so a second write restarts the animation.
  el.classList.remove("dev-source-saved");
  requestAnimationFrame(() => {
    el.classList.add("dev-source-saved");
    setTimeout(() => el.classList.remove("dev-source-saved"), SAVED_MS);
  });
};

// The dev server's reload waits while any editor is open (server.ts DEV_SCRIPT).
const busyChecks: (() => boolean)[] = [];
export const registerBusy = (busy: () => boolean): void => {
  busyChecks.push(busy);
};
/**
 * Editors being opened: reading the source and the macros takes a few awaits
 * before an editor counts itself open, and a swap landing in that window
 * replaced the drawing it was opening on, so the double-click did nothing
 * (e2e/specs/grammar-editor.spec.ts, 1 run in 156, 2026-11-27).
 */
let opening = 0;
export const whileOpening = async <T>(work: () => Promise<T>): Promise<T> => {
  opening += 1;
  try {
    return await work();
  } finally {
    opening -= 1;
  }
};
/**
 * Each editor's way in from code rather than a gesture: given an element,
 * open it and say true, or say false when it is not that editor's. The block
 * palette (insert.ts) opens what it inserted this way once the page rebuilds.
 */
type Opener = (el: HTMLElement) => boolean | Promise<boolean>;
/** Whether an editor could take `el`: cheap, side-effect free, and may say yes where the opener then declines (it reads the source). */
type Accepts = (el: HTMLElement) => boolean;
const openers: { readonly open: Opener; readonly accepts: Accepts | undefined }[] = [];
export const registerOpener = (open: Opener, accepts?: Accepts): void => { openers.push({ open, accepts }); };
/** Open `el` in the first editor that takes it, asking them in turn; false when none does. */
export const openInEditor = async (el: HTMLElement): Promise<boolean> => {
  for (const { open } of openers) if (await open(el)) return true;
  return false;
};
/** Whether some editor may take `el` (openInEditor can still say no); an editor that did not say what it takes counts as taking anything. */
export const canOpenInEditor = (el: HTMLElement): boolean => openers.some(({ accepts }) => accepts === undefined || accepts(el));

window.__sourceEdit = {
  busy: () => opening > 0 || busyChecks.some((busy) => busy()),
  shift: (edit) => { shiftPageSpans(edit, document.documentElement); forgetView(edit.file); },
};
