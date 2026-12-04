/*
 * Debugging aids from @appulsauce/page-replay (TASK-44.4), switched on in the dev
 * panel (theme-ui.ts) and read here from <html>'s attributes, as build-status.ts
 * reads its own:
 *
 * - data-perf-hud="on": the mangohud-style performance overlay (frame rate, frame
 *   times, long frames, heap, DOM size).
 * - data-recorder="on": a small bar at the bottom left that records a session
 *   (Record, interact, Stop) and copies the last recording to the clipboard, with
 *   what a bug ticket needs: the page, the browser and the viewport. A recording is
 *   replayed through Playwright's real input by page-replay's `replay` CLI.
 *
 * Dev-only: served at /__dev/page-debug.js to a trusted peer (server.ts). The
 * recording keeps every localStorage key, so a replay starts from the same
 * settings; password fields are never recorded (page-replay redacts them).
 */

import { attachPerfHud, type PerfHud } from "@appulsauce/page-replay/perf-hud";
import { createRecorder, type Recorder, type Recording } from "@appulsauce/page-replay/recorder";
import HUD_CSS from "@appulsauce/page-replay/perf-hud.css";
import { bindingOf, bindings, eventInitOf } from "./hotkeys";
import { ERROR_CLASS } from "./source-edit/core";
import { glyph } from "./icons";
import { showToast } from "./toast";

const HUD_ATTR = "data-perf-hud";
const RECORDER_ATTR = "data-recorder";
/** The last recording, kept for the tab so a reload does not lose it before it is copied. */
const LAST_KEY = "dev-page-replay-last";
/** How long a copy's check or cross shows before the copy glyph is back, in ms. */
const OUTCOME_MS = 1500;

const BAR_CSS = String.raw`
.dev-recorder {
  position: fixed; inset: auto auto 12px 12px; margin: 0; padding: 4px;
  display: flex; align-items: center; gap: 2px;
  border: 1px solid var(--control-border); border-radius: var(--radius-md, 6px);
  background: var(--bg-color); color: var(--text-color); font: 500 0.8125rem/1 var(--body-font-stack, system-ui, sans-serif);
}
.dev-recorder:not(:popover-open) { display: none; }
.dev-recorder button {
  display: inline-grid; place-items: center; inline-size: 32px; block-size: 32px; padding: 0;
  border: 0; border-radius: var(--radius-sm, 3px); background: transparent; color: inherit; cursor: pointer;
}
.dev-recorder button:hover { background: var(--surface-hover); }
.dev-recorder button > svg { flex: none; }
.dev-recorder button[data-recording] { color: var(--error-color, #c0392b); }
.dev-recorder button:disabled { color: var(--muted-color); cursor: not-allowed; background: transparent; }
.dev-recorder [data-outcome="failed"] { color: var(--error-color, #c0392b); }
.dev-recorder-time:empty { display: none; }
.dev-recorder-time { min-inline-size: 4ch; padding-inline: 4px; font-variant-numeric: tabular-nums; color: var(--muted-color); }
@media (any-pointer: coarse) { .dev-recorder button { inline-size: 44px; block-size: 44px; } }
`;

const addStyle = (css: string): void => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
};

const isOn = (attr: string): boolean => document.documentElement.getAttribute(attr) === "on";

/**
 * Put `text` on the clipboard. The dev server is opened over plain http from a
 * phone on the LAN, where the Clipboard API does not exist (it needs a secure
 * context), so there the old copy command, on a hidden textarea, does it.
 */
const copyText = async (text: string): Promise<boolean> => {
  if (window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  // eslint-disable-next-line sonarjs/deprecation -- the only copy there is outside a secure context (http on the LAN)
  const done = document.execCommand("copy");
  area.remove();
  return done;
};

/** What a bug ticket needs besides the recording: where, in what, at what size. */
const ticketOf = (recording: Recording): string => JSON.stringify({
  kind: "page-replay",
  page: { url: location.href, title: document.title },
  browser: navigator.userAgent,
  viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
  copied: new Date().toISOString(),
  recording,
}, null, 2);

/**
 * What a stop gives: the ticket's text, whether it is kept across a reload (sessionStorage took it), and where
 * the dev server saved it (null when it could not).
 */
interface Kept { readonly text: string; readonly events: number; readonly acrossReload: boolean; readonly saved: Promise<string | null> }

/** Save `recording` through the dev server into .scratch/replays/ (server.ts); its path there, or null. */
const saveToDisk = async (recording: Recording): Promise<string | null> => {
  try {
    const res = await fetch("/__dev/replays", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forester-Dev-Token": (window as Window & { __devToken?: string }).__devToken ?? "" },
      body: JSON.stringify(recording),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const answer = (await res.json()) as { path?: unknown };
    return typeof answer.path === "string" ? answer.path : null;
  } catch {
    return null;
  }
};

interface Bar {
  readonly root: HTMLElement;
  readonly recorder: Recorder;
  /** Start recording, or stop and keep the recording: what happened, or the error that stopped it. */
  readonly toggle: () => { readonly started: true } | { readonly kept: Kept } | { readonly error: string; readonly starting: boolean };
  readonly copyLast: () => Promise<boolean>;
}

const MODIFIERS = new Set(["Control", "Alt", "Shift", "Meta"]);

/**
 * `recording` without the modifiers pressed at its end: a recording stopped by
 * its key ends with that key's modifiers going down (the key itself is never
 * recorded), and a replay would leave them held. They are the modifier keydowns
 * after the last other key event, wherever they fall among the rest: a scroll
 * the page was still finishing can be recorded after them (Firefox, 6 runs in
 * 40 of e2e/specs/recorder-key.spec.ts, 2026-12-04).
 */
const withoutTrailingModifiers = (recording: Recording): Recording => {
  const isModifierDown = (e: Recording["events"][number]): boolean => e.type === "keydown" && MODIFIERS.has(e.key);
  // No findLastIndex in this lib target: the last such index, by a fold.
  const lastKey = recording.events.reduce((last, e, i) => ((e.type === "keydown" || e.type === "keyup") && !isModifierDown(e) ? i : last), -1);
  return { ...recording, events: recording.events.filter((e, i) => i < lastKey || !isModifierDown(e)) };
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const createBar = (after: () => void): Bar => {
  const root = document.createElement("div");
  root.className = "dev-recorder";
  root.popover = "manual";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Session recorder");
  const record = document.createElement("button");
  const time = document.createElement("span");
  time.className = "dev-recorder-time";
  const copy = document.createElement("button");
  root.append(record, time, copy);
  // The bar's own clicks are not part of the session. Each press names the source span it landed in, so a replay
  // aims at the same element after the page has moved; and the page's errors, the editors' refusals among them,
  // are kept with the session so a replay can say whether it ended the same way.
  const recorder = createRecorder({
    ignore: root,
    storagePrefixes: [""],
    anchor: (el) => el.closest<HTMLElement>("[data-src]")?.dataset["src"],
    errors: true,
    errorSelector: `.${ERROR_CLASS}`,
  });
  let started = 0;
  let ticking = 0;
  let last = sessionStorage.getItem(LAST_KEY);

  const show = (): void => {
    const on = recorder.isRecording();
    record.innerHTML = glyph(on ? "square" : "record");
    record.toggleAttribute("data-recording", on);
    const label = on ? "Stop recording" : "Record a session";
    record.setAttribute("aria-label", label);
    record.title = label;
    copy.innerHTML = glyph("copy");
    copy.disabled = last === null || on;
    const copyLabel = last === null ? "Copy last replay (nothing recorded yet)" : "Copy last replay, with the page and browser, for a bug ticket";
    copy.setAttribute("aria-label", copyLabel);
    copy.title = copyLabel;
    if (!on) time.textContent = "";
  };
  const tick = (): void => {
    const s = Math.floor((performance.now() - started) / 1000);
    time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  const stop = (): ReturnType<Bar["toggle"]> => {
    clearInterval(ticking);
    try {
      const recording = withoutTrailingModifiers(recorder.stop());
      last = ticketOf(recording);
      let acrossReload = true;
      try { sessionStorage.setItem(LAST_KEY, last); } catch { acrossReload = false; /* too large to keep across a reload: kept for this page */ }
      return { kept: { text: last, events: recording.events.length, acrossReload, saved: saveToDisk(recording) } };
    } catch (error) {
      return { error: messageOf(error), starting: false };
    }
  };
  const start = (): ReturnType<Bar["toggle"]> => {
    try {
      recorder.start();
    } catch (error) {
      // Whatever it attached before it failed goes with it.
      try { recorder.stop(); } catch { /* it had not started */ }
      return { error: messageOf(error), starting: true };
    }
    started = performance.now();
    tick();
    ticking = window.setInterval(tick, 1000);
    return { started: true };
  };
  const toggle = (): ReturnType<Bar["toggle"]> => {
    const outcome = recorder.isRecording() ? stop() : start();
    show();
    return outcome;
  };

  /** Copy `text`, then show the outcome on the button: a check, or a cross for a copy that failed or threw. */
  const copyLast = async (): Promise<boolean> => {
    if (last === null) return false;
    const done = await copyText(last).catch(() => false);
    copy.innerHTML = glyph(done ? "check" : "x");
    copy.dataset["outcome"] = done ? "copied" : "failed";
    if (!done) copy.title = "Not copied: the browser refused the clipboard";
    setTimeout(() => { delete copy.dataset["outcome"]; show(); }, OUTCOME_MS);
    return done;
  };
  record.addEventListener("click", () => { report(toggle(), false); after(); });
  copy.addEventListener("click", () => { void copyLast(); });
  show();
  return { root, recorder, toggle, copyLast };
};

/** How long a start or stop message shows, ms; an error stays until the next message. */
const NOTICE_MS = 4000;

/**
 * Say what a start or stop did. From the bar, its own button and timer already
 * show a start; a stop and any failure are said either way.
 */
const report = (outcome: ReturnType<Bar["toggle"]>, byKey: boolean, copyLast?: () => Promise<boolean>): void => {
  if ("error" in outcome) {
    showToast(`${outcome.starting ? "Recording did not start" : "Recording did not stop cleanly; nothing was kept"}: ${outcome.error}`, { tone: "error" });
  } else if ("started" in outcome) {
    if (byKey) showToast(`Recording a session. ${bindings()["toggle-recording"]} stops it.`, { hideAfter: NOTICE_MS });
  } else {
    const where = outcome.kept.acrossReload ? "kept as the last replay" : "kept as the last replay for this page only (too large to keep across a reload)";
    const copy = copyLast;
    const { events } = outcome.kept;
    void outcome.kept.saved.then((path) => {
      const file = path === null ? " Not saved to disk: the dev server did not take it." : ` Saved as ${path}.`;
      showToast(`Recording stopped: ${String(events)} events, ${where}.${file}`, {
        hideAfter: NOTICE_MS * 2,
        ...(copy === undefined ? {} : { action: { label: "Copy", run: () => { void copy().then((done) => { if (!done) showToast("Not copied: the browser refused the clipboard.", { tone: "error" }); }); } } }),
      });
    });
  }
};

/** Below the page's top-right controls when the HUD would cover them (a phone's width); its own corner otherwise. */
const placeHud = (): void => {
  const el = document.querySelector<HTMLElement>(".perf-hud");
  const controls = document.querySelector(".page-controls");
  if (el === null || controls === null || el.hidden) return;
  el.style.removeProperty("inset-block-start");
  const [a, b] = [el.getBoundingClientRect(), controls.getBoundingClientRect()];
  if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) el.style.insetBlockStart = `${String(b.bottom + 8)}px`;
};

/**
 * The recording key (src/dev/hotkeys.ts), anywhere on the page, fields too. On
 * the window in the capture phase, attached before any recording starts, so it
 * comes before the recorder's own listeners (also there, attached at a start):
 * neither the key that starts nor the one that stops is in the recording, nor
 * the releases of the starting key's keys, so a replay never presses it.
 */
const wireRecordingKey = (toggle: () => ReturnType<Bar["toggle"]>): void => {
  let releasing = new Set<string>();
  window.addEventListener("keydown", (event) => {
    const binding = bindings()["toggle-recording"];
    if (bindingOf(event) !== binding) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    if (!("started" in toggle())) return;
    const keys = eventInitOf(binding);
    const held: [string, boolean | undefined][] = [["Control", keys.ctrlKey], ["Alt", keys.altKey], ["Shift", keys.shiftKey], ["Meta", keys.metaKey], [keys.code ?? "", true]];
    releasing = new Set(held.filter(([name, down]) => down === true && name !== "").map(([name]) => name));
  }, { capture: true });
  window.addEventListener("keyup", (event) => {
    const name = releasing.has(event.code) ? event.code : event.key;
    if (!releasing.delete(name)) return;
    event.stopImmediatePropagation();
  }, { capture: true });
};

const init = (): void => {
  addStyle(HUD_CSS);
  addStyle(BAR_CSS);
  // The panel's option is the only switch: no key of the HUD's own, nothing it remembers apart.
  let hud: PerfHud | null = null;
  let bar: Bar | null = null;
  const apply = (): void => {
    if (isOn(HUD_ATTR)) { hud ??= attachPerfHud({ key: null, storageKey: "dev-perf-hud-unused" }); hud.show(true); placeHud(); } else hud?.show(false);
    // A session being recorded keeps the bar, switched off or never on (started by key): it goes when stopped.
    if (isOn(RECORDER_ATTR) || bar?.recorder.isRecording() === true) {
      bar ??= createBar(apply);
      if (!bar.root.isConnected) { document.body.append(bar.root); bar.root.showPopover(); }
    } else {
      bar?.root.remove();
    }
  };
  wireRecordingKey(() => {
    bar ??= createBar(apply);
    const outcome = bar.toggle();
    apply();
    report(outcome, true, bar.copyLast);
    return outcome;
  });
  apply();
  window.addEventListener("resize", placeHud);
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: [HUD_ATTR, RECORDER_ATTR] });
};

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
