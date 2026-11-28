/*
 * What every in-page source editor shares: reading the bytes behind a span,
 * writing an edit back, keeping the page's other spans current, the inline
 * error, and the busy gate the dev server's reload waits on.
 *
 * The routes are server.ts's /__dev/source and /__dev/source-edit; the span
 * arithmetic is scripts/build/source-span.ts.
 */

import { CONTENT_SWAPPED } from "../events";
import { formatSourceSpan, parseSourceSpan, shiftSpan, type SourceSpan, type SpanEdit } from "../../build/source-span";
import { forgetView } from "./views";

declare global {
  interface Window {
    __devToken?: string;
    __sourceEdit?: { busy: () => boolean };
  }
}

const TOKEN_HEADER = "X-Forester-Dev-Token";
const devHeaders = (): Record<string, string> => ({ [TOKEN_HEADER]: window.__devToken ?? "" });

/** The span an element carries, or null. */
export const spanOf = (el: HTMLElement): SourceSpan | null => parseSourceSpan(el.dataset["src"] ?? "");

/** The source bytes a span names now, or null when the server will not give them. */
export const readSource = async (span: SourceSpan): Promise<string | null> => {
  const response = await fetch(`/__dev/source?src=${encodeURIComponent(formatSourceSpan(span))}`, { headers: devHeaders() });
  if (!response.ok) return null;
  return (await response.json() as { text: string }).text;
};

export type WriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string; readonly detail?: string };

/** Shift every span on the page past an edit; drop the ones it cut into. */
const shiftPageSpans = (edit: SpanEdit, except: HTMLElement): void => {
  for (const el of document.querySelectorAll<HTMLElement>("[data-src]")) {
    if (el === except) continue;
    const span = spanOf(el);
    if (span === null) continue;
    const moved = shiftSpan(span, edit);
    if (moved === null) delete el.dataset["src"];
    else el.dataset["src"] = formatSourceSpan(moved);
  }
};

/**
 * Replace the bytes `host`'s span names, if they still read `expected`. On
 * success `host` gets its new span and every other span on the page is shifted,
 * so a second edit works before the rebuild lands.
 */
export const writeSource = async (host: HTMLElement, span: SourceSpan, expected: string, replacement: string): Promise<WriteResult> => {
  try {
    const response = await fetch("/__dev/source-edit", {
      method: "POST",
      headers: { ...devHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ src: formatSourceSpan(span), expected, replacement }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json() as { src?: string; edit?: SpanEdit; reason?: string; current?: string };
    if (!response.ok || body.src === undefined || body.edit === undefined) {
      const message = body.reason === "stale"
        ? "The source changed since this page was built. Reload and try again."
        : `The write was refused (${body.reason ?? response.status}).`;
      return body.current === undefined ? { ok: false, message } : { ok: false, message, detail: `Now in the file:\n${body.current}` };
    }
    host.dataset["src"] = body.src;
    shiftPageSpans(body.edit, host);
    forgetView(span.file);
    return { ok: true };
  } catch (error: unknown) {
    return { ok: false, message: "The write failed.", detail: error instanceof Error ? error.message : String(error) };
  }
};

/** An inline error: one line saying what failed, the rest behind "Details". */
export const errorBox = (message: string, detail?: string): HTMLElement => {
  const box = document.createElement("span");
  box.className = "dev-source-error";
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

/** Run `reset` after each in-place content swap (scripts/dev/events.ts). */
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
const openers: Opener[] = [];
export const registerOpener = (open: Opener): void => { openers.push(open); };
/** Open `el` in the first editor that takes it, asking them in turn; false when none does. */
export const openInEditor = async (el: HTMLElement): Promise<boolean> => {
  for (const open of openers) if (await open(el)) return true;
  return false;
};

window.__sourceEdit = { busy: () => opening > 0 || busyChecks.some((busy) => busy()) };
