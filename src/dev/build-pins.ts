/*
 * Build errors pinned to the block they come from (TASK-1.25.1).
 *
 * When a build fails, each forester diagnostic that names a tree on this page
 * and a line (build-diagnostics.ts) is placed. The page's spans are the file it
 * was built from, and a failed build leaves the page as it was, while the error
 * is reported in the file as it is now (often edited outside the page). So the
 * page keeps a copy of each file it draws as the last passing build read it
 * (the server keeps those, `?built=1`: a page loaded while the build fails
 * would otherwise copy the broken file), taken when it loads and after every
 * build that passes (not on a swap: one can come without a passing build), and
 * maps the error's line back to that copy (a line diff, lineBefore) before
 * turning it into a byte offset; the innermost block whose
 * `data-src` span holds that offset gets a flat red tint and a small badge in
 * the margin. The
 * badge is a button (focusable), and its tooltip, shown on hover and on focus,
 * holds the message. Diagnostics that cannot be placed stay in the build panel
 * only. The next build that does not fail takes every pin away.
 *
 * Spans are trusted only while the page knows them to be current: not while it
 * waits for a reload after a write it could not follow (`data-dev-stale` on the
 * root, blocks.ts markStale), and only when the span, read in the copy, still
 * looks like an element there (starts with `\`, `#` or `{` and ends with `}`).
 * A write the page followed (its spans shifted) and then a failed build is the
 * case the copy does not cover; the check then refuses rather than pins wrongly.
 *
 * The badges sit in a layer of their own outside the article, so the editors'
 * view of the content is unchanged; the tint is a class on the block.
 */

import { atEndOfInput, byteOffsetOf, diagnosticsIn, lineBefore, lineOfOffset, locateContext, sameFile, texErrorsIn, unclosedOpener, type Diagnostic } from "./build-diagnostics";
import { CONTENT_SWAPPED } from "./events";

const MARK = "dev-build-error";
const LAYER_ID = "dev-build-pins";

const CSS = `
.${MARK} { background-color: color-mix(in srgb, var(--danger-color, #b3261e) 10%, transparent); border-radius: 3px; }
#${LAYER_ID} { position: absolute; inset: 0 auto auto 0; z-index: 899; }
#${LAYER_ID} .dev-pin {
  position: absolute; inline-size: 20px; block-size: 20px; padding: 0; display: grid; place-items: center;
  font: 700 0.75rem/1 system-ui, sans-serif; color: var(--on-danger-color, #fff); background: var(--danger-color, #b3261e);
  border: 0; border-radius: 50%; cursor: help;
}
#${LAYER_ID} .dev-pin-tip {
  position: absolute; inset-block-start: calc(100% + 6px); inset-inline-end: 0; inline-size: max-content; max-inline-size: min(28rem, 80vw);
  padding: 6px 8px; font: 400 0.8125rem/1.35 system-ui, sans-serif; text-align: start; white-space: pre-wrap;
  color: var(--text-color, #1b1b21); background: var(--bg-color, #fff);
  border: 1px solid color-mix(in srgb, var(--danger-color, #b3261e) 45%, transparent); border-radius: 4px;
  box-shadow: 0 4px 14px rgb(0 0 0 / 18%); visibility: hidden;
}
#${LAYER_ID} .dev-pin:is(:hover, :focus-visible) .dev-pin-tip { visibility: visible; }
`;

interface Pin { readonly el: HTMLElement; readonly messages: string[] }

let pins: Pin[] = [];
/** Each file this page draws, as it was when the page was built (read on load and after each swap). */
let built = new Map<string, string>();
/** The last details pinned, to place again on the blocks a swap brings. */
let lastDetails: readonly string[] = [];
let layer: HTMLElement | null = null;
/** Bumped by every new verdict: a slower placement of an older build drops its result. */
let turn = 0;

const headers = (): Record<string, string> => ({ "X-Forester-Dev-Token": window.__devToken ?? "" });

/** `file` as it is now, or with `built` as the last passing build read it (the file as it is now while none has). */
const readFile = async (file: string, built = false): Promise<string | null> => {
  const url = (asBuilt: boolean): string => `/__dev/source?file=${encodeURIComponent(file)}${asBuilt ? "&built=1" : ""}`;
  // Bounded: a failed build's pins wait for these reads (`copying`), so one the server never answers would hold them.
  const get = (asBuilt: boolean): Promise<Response | null> =>
    fetch(url(asBuilt), { headers: headers(), signal: AbortSignal.timeout(10_000) }).catch(() => null);
  let response = await get(built);
  if (built && response?.status === 404) response = await get(false);
  if (response?.ok !== true) return null;
  return (await response.json() as { text: string }).text;
};

const spanOf = (el: HTMLElement): { file: string; start: number; end: number } | null => {
  const m = /^(.*):(\d+)-(\d+)$/.exec(el.dataset["src"] ?? "");
  return m === null ? null : { file: m[1]!, start: Number(m[2]), end: Number(m[3]) };
};

/** The files this page draws, by their spans. */
const pageFiles = (): Set<string> =>
  new Set([...document.querySelectorAll<HTMLElement>("article [data-src]")].map((el) => spanOf(el)?.file).filter((f): f is string => f !== undefined));

/** Whether the bytes `start`-`end` of `bytes` read as an element: `\…}`, `#…}` or `{…}`. */
const looksLikeElement = (bytes: Uint8Array, start: number, end: number): boolean => {
  if (end <= start || end > bytes.length) return false;
  const first = String.fromCodePoint(bytes[start]!);
  return String.raw`\#{`.includes(first) && bytes[end - 1] === "}".codePointAt(0);
};

/** The innermost block on the page whose span in `file` holds `offset`, and still looks like an element there. */
const blockAt = (file: string, offset: number, bytes: Uint8Array): HTMLElement | null => {
  let best: { el: HTMLElement; size: number } | null = null;
  for (const el of document.querySelectorAll<HTMLElement>("article [data-src]")) {
    const span = spanOf(el);
    if (span?.file !== file || offset < span.start || offset >= span.end) continue;
    if (best === null || span.end - span.start < best.size) best = { el, size: span.end - span.start };
  }
  if (best === null) return null;
  // An inline element (a formula, an emphasis) marks the block around it.
  let el: HTMLElement | null = best.el;
  while (el !== null && getComputedStyle(el).display.startsWith("inline")) el = el.parentElement?.closest<HTMLElement>("article [data-src]") ?? null;
  if (el === null) return null;
  const span = spanOf(el)!;
  return looksLikeElement(bytes, span.start, span.end) ? el : null;
};

const clear = (): void => {
  for (const pin of pins) pin.el.classList.remove(MARK);
  pins = [];
  layer?.remove();
  layer = null;
};

/** Draw a badge at each pinned block's top end, in document coordinates. */
const draw = (): void => {
  layer?.remove();
  layer = null;
  if (pins.length === 0) return;
  layer = document.createElement("div");
  layer.id = LAYER_ID;
  for (const pin of pins) {
    if (!pin.el.isConnected) continue;
    const rect = pin.el.getBoundingClientRect();
    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "dev-pin";
    badge.textContent = "!";
    const tip = document.createElement("span");
    tip.className = "dev-pin-tip";
    tip.setAttribute("role", "tooltip");
    tip.id = `dev-pin-tip-${String(pins.indexOf(pin))}`;
    tip.textContent = pin.messages.join("\n");
    badge.setAttribute("aria-label", `Build error: ${pin.messages.join("; ")}`);
    badge.setAttribute("aria-describedby", tip.id);
    badge.append(tip);
    badge.style.insetBlockStart = `${String(rect.top + window.scrollY - 6)}px`;
    badge.style.insetInlineStart = `${String(rect.right + window.scrollX - 14)}px`;
    layer.append(badge);
  }
  document.body.append(layer);
};

/** The copying in flight: a failed build's pins wait for it (a page that loads during a failure pins at once). */
let copying: Promise<void> = Promise.resolve();

/** Copy each file the page draws as the last passing build read it: the page was built from those. */
const takeCopies = (): Promise<void> => {
  copying = (async () => {
    const next = new Map<string, string>();
    for (const file of pageFiles()) {
      const text = await readFile(file, true);
      if (text !== null) next.set(file, text);
    }
    built = next;
  })();
  return copying;
};

/** The diagnostics a failed build's details place: forester's (an unterminated group at the group, not the file's end) and TeX's, found by their context. */
const placeable = (details: readonly string[], texts: ReadonlyMap<string, string>): Diagnostic[] => {
  const found: Diagnostic[] = [];
  for (const d of details.flatMap((x) => diagnosticsIn(x))) {
    const file = [...texts.keys()].find((f) => sameFile(d.file, f));
    const text = file === undefined ? undefined : texts.get(file);
    if (text === undefined || !atEndOfInput(d.message)) { found.push(d); continue; }
    // Reported at the end of the file: placed where the group opens, or not at all (TASK-42.3).
    const opener = unclosedOpener(text, d.message);
    if (opener !== null) found.push({ ...d, line: lineOfOffset(text, opener), column: 0 });
  }
  // A figure's LaTeX names no tree: its context line, found once in one drawn tree, places it (TASK-42.2).
  for (const e of details.flatMap((x) => texErrorsIn(x))) {
    const hits = [...texts].map(([file, text]) => ({ file, text, at: locateContext(text, e.context) })).filter((h) => h.at !== null);
    if (hits.length !== 1) continue;
    const hit = hits[0]!;
    found.push({ kind: "error", code: "latex", file: hit.file, line: lineOfOffset(hit.text, hit.at!), column: 0, message: e.message });
  }
  return found;
};

/**
 * Pin the diagnostics of a build's failed stages (`details`); after a build that passed (`failed` false),
 * take every pin away and copy the files the page now draws. Only a passing run copies: one that failed
 * with nothing placeable (a LaTeX error, katex-check) would otherwise copy the broken files.
 */
export const pinBuildErrors = async (details: readonly string[], failed = details.length > 0): Promise<void> => {
  const mine = ++turn;
  lastDetails = details;
  if (!failed) { clear(); await takeCopies(); return; }
  if (document.documentElement.dataset["devStale"] !== undefined) { clear(); return; }
  await copying;
  const now = new Map<string, string>();
  for (const file of pageFiles()) {
    const text = await readFile(file);
    if (text !== null) now.set(file, text);
  }
  const placed = new Map<HTMLElement, string[]>();
  for (const d of placeable(details, now)) {
    const file = [...now.keys()].find((f) => sameFile(d.file, f));
    const after = file === undefined ? undefined : now.get(file);
    if (file === undefined || after === undefined) continue;
    // The error's line in the file the page was built from; the column holds only where the line is unchanged.
    const before = built.get(file) ?? after;
    const line = lineBefore(before, after, d.line);
    const offset = byteOffsetOf(before, line, line === d.line && before === after ? d.column : 0);
    const el = offset === null ? null : blockAt(file, offset, new TextEncoder().encode(before));
    if (el === null) continue;
    placed.set(el, [...(placed.get(el) ?? []), `${d.message} (${d.kind}[${d.code}], line ${String(d.line)})`]);
  }
  if (mine !== turn) return;
  clear();
  pins = [...placed].map(([el, messages]) => ({ el, messages }));
  for (const pin of pins) pin.el.classList.add(MARK);
  draw();
};

export const initBuildPins = (): void => {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  void takeCopies();
  // A swap replaces the blocks the pins were on: place them again on the new ones.
  window.addEventListener(CONTENT_SWAPPED, () => { clear(); if (lastDetails.length > 0) void pinBuildErrors(lastDetails, true); });
  // The blocks move with the layout: the badges follow.
  new ResizeObserver(() => { if (pins.length > 0) draw(); }).observe(document.body);
};
