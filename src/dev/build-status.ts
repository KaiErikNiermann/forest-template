/*
 * Dev-only build badge (strict TypeScript), bottom right of every page.
 *
 * Served type-stripped at /__dev/build-status.js by the dev server (server.ts),
 * on localhost (or the LAN in LAN mode) only; never part of the published output.
 *
 * Compact, it is one line: building with the time so far, or how long ago the
 * last build finished, or that it failed. Expanded, it lists every stage of the
 * latest build with its status and duration. The dev panel's "Build" setting
 * (data-build-view on <html>) picks how a tab starts; clicking the badge
 * switches it for that tab, kept across the reload each build ends with.
 *
 * It knows no stage by name. It draws the BuildRun the server folds from the
 * build's own events (src/build/build-run.ts): the rows are whatever stages
 * the build planned, straight from the stage registry, so a new stage appears
 * here with no change to this file. State arrives once from
 * /__dev/build-status and then as `forester:build` DOM events, which the dev
 * server's injected script dispatches for every socket message.
 *
 * Typechecked via src/dev/tsconfig.json.
 */

import type { BuildRun, StageRow, StageStatus } from "../build/build-run";
import { failureView } from "./build-failure";
import { initBuildPins, pinBuildErrors } from "./build-pins";
import { glyph, lucide } from "./icons";

interface Snapshot {
  readonly run: BuildRun | null;
  readonly building: boolean;
  readonly lastBuildEpoch: number | null;
  /** Source files the server loaded that changed since: it runs older code than the checkout (server.ts staleCode). */
  readonly staleFiles?: readonly string[];
}

type SocketMessage =
  | { readonly type: "build_start" }
  | { readonly type: "build_done"; readonly epoch: number }
  | { readonly type: "build_run"; readonly run: BuildRun }
  | { readonly type: "server_stale"; readonly files: readonly string[] }
  | { readonly type: "reload" }
  // The page update the server is at, on connecting (server.ts pagesVersion): for the reload, not the badge.
  | { readonly type: "pages" };

(() => {
  // Only the dev server serves this module, and only to a trusted peer (server.ts isTrustedPeer).
  // Inside a flow-board node (a page opened with ?embed) the board shows its own.
  if ("embed" in document.documentElement.dataset) return;

  // The last finish time, for the line shown before this server has built.
  const EPOCH_KEY = "forester_build_status";

  // Lucide glyphs, 16px (src/dev/icons.ts); constants only.
  const GLYPH: Readonly<Record<StageStatus, string>> = {
    pending: lucide('<circle cx="12" cy="12" r="4" stroke-dasharray="2 3"/>'),
    running: glyph("loader-circle"),
    ran: glyph("check"),
    cached: glyph("check"),
    failed: glyph("x"),
    skipped: lucide('<path d="M5 12h14"/>'),
  };
  const STATUS_LABEL: Readonly<Record<StageStatus, string>> = {
    pending: "waiting", running: "running", ran: "ran", cached: "cached", failed: "failed", skipped: "skipped",
  };

  const CSS = `
#build-indicator {
  /* Over the page and its own controls (20, popovers 30), under what an editor opens (its menus, 1000): a menu the user opened is never hidden behind it. */
  position: fixed; inset-block-end: 12px; inset-inline-end: 12px; z-index: 900;
  display: flex; flex-direction: column; align-items: flex-end; gap: 6px;
  font: 0.75rem/1.4 system-ui, sans-serif; color: var(--text-color, #1b1b21);
}
#build-indicator .bi-pill {
  display: flex; align-items: center; gap: 6px; padding: 6px 12px; cursor: pointer;
  border: 1px solid var(--bi-state); border-radius: 6px;
  background: var(--bg-color, #fff); color: inherit; font: inherit;
}
#build-indicator .bi-pill:focus-visible { outline: 2px solid var(--link-color, #174d8b); outline-offset: 2px; }
#build-indicator .bi-dot { inline-size: 8px; block-size: 8px; border-radius: 50%; flex: none; background: var(--bi-state); }
#build-indicator[data-state="building"] .bi-dot { animation: bi-pulse 1s ease-in-out infinite; }
#build-indicator .bi-muted { color: var(--muted-color, #6b7280); }
#build-indicator .bi-state { color: var(--bi-state); }
#build-indicator[data-state="building"] { --bi-state: #ca8a04; }
#build-indicator[data-state="built"] { --bi-state: #16a34a; }
#build-indicator[data-state="failed"], #build-indicator[data-state="stale"] { --bi-state: #dc2626; }
#build-indicator .bi-panel {
  /* Rows at their content's height: with the height cap below, Firefox shrank auto rows to their minimum, so a
     failure's wrapped text (no 24px floor) ran over the rows under it; the panel scrolls instead (2026-11-27). */
  display: grid; grid-template-columns: 16px minmax(0, 1fr) max-content; grid-auto-rows: max-content; column-gap: 8px;
  min-inline-size: 16rem; max-inline-size: min(24rem, calc(100vw - 24px));
  max-block-size: min(70vh, 32rem); overflow-y: auto; padding: 6px 10px;
  border: 1px solid var(--code-border-color, rgb(12 23 64 / 0.12)); border-radius: 6px;
  background: var(--bg-color, #fff); box-shadow: 0 6px 18px rgb(10 22 60 / 0.18);
}
#build-indicator .bi-panel[hidden] { display: none; }
#build-indicator .bi-head {
  grid-column: 1 / -1; display: flex; justify-content: space-between; gap: 12px;
  padding-block: 2px 6px; font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
}
#build-indicator .bi-row { display: contents; }
#build-indicator .bi-row > * { min-block-size: 24px; display: flex; align-items: center; }
#build-indicator .bi-row svg { flex: none; }
#build-indicator .bi-name { font: 0.75rem/1.4 var(--font-mono, ui-monospace, monospace); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#build-indicator .bi-time { justify-content: flex-end; font-variant-numeric: tabular-nums; }
/* A stage's parts: its cache check, the external tools it ran, its own timed steps; under it, a bar for each part's share of the stage. */
#build-indicator .bi-toggle {
  display: flex; align-items: center; gap: 4px; min-inline-size: 0; padding: 0; border: 0; background: none; color: inherit; cursor: pointer;
  font: 0.75rem/1.4 var(--font-mono, ui-monospace, monospace);
}
#build-indicator .bi-toggle:focus-visible { outline: 2px solid var(--link-color, #174d8b); outline-offset: 1px; border-radius: 2px; }
#build-indicator .bi-toggle svg { transition: rotate 120ms; }
#build-indicator .bi-toggle[aria-expanded="true"] svg { rotate: 90deg; }
#build-indicator .bi-part { display: contents; color: var(--muted-color, #6b7280); }
#build-indicator .bi-part > * { min-block-size: 20px; display: flex; align-items: center; }
#build-indicator .bi-part-label { grid-column: 2; flex-direction: column; align-items: stretch; justify-content: center; gap: 2px; padding-inline-start: 18px; min-inline-size: 0; }
#build-indicator .bi-part-label > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#build-indicator .bi-part[data-within] .bi-part-label { padding-inline-start: 30px; }
#build-indicator .bi-part[data-kind="tool"] .bi-part-label > span { font-family: var(--font-mono, ui-monospace, monospace); color: var(--text-color, #1b1b21); }
#build-indicator .bi-part-bar { block-size: 2px; border-radius: 1px; background: color-mix(in srgb, currentColor 22%, transparent); }
#build-indicator .bi-part-bar > i { display: block; block-size: 100%; inline-size: var(--share); border-radius: 1px; background: currentColor; }
#build-indicator .bi-part .bi-time { grid-column: 3; }
#build-indicator .bi-row > .bi-detail { grid-column: 2 / -1; display: flex; flex-direction: column; align-items: stretch; gap: 4px; min-block-size: 0; padding-block-end: 6px; color: #dc2626; }
#build-indicator .bi-detail > * { display: block; min-inline-size: 0; overflow-wrap: anywhere; }
#build-indicator .bi-detail-head { font-weight: 500; }
#build-indicator .bi-detail-body { margin: 0; font: 0.75rem/1.4 var(--font-mono, ui-monospace, monospace); white-space: pre-wrap; max-block-size: 12rem; overflow-y: auto; }
#build-indicator [data-status="running"] { color: #ca8a04; }
/* Only the status glyph spins, not a running stage's disclosure chevron. */
#build-indicator [data-status="running"] .bi-glyph svg { animation: bi-spin 0.9s linear infinite; }
#build-indicator [data-status="ran"] { color: #16a34a; }
#build-indicator [data-status="failed"] { color: #dc2626; }
#build-indicator [data-status="cached"], #build-indicator [data-status="skipped"], #build-indicator [data-status="pending"] { color: var(--muted-color, #6b7280); }
@keyframes bi-pulse { 0%, 100% { opacity: 0.4; } 50% { opacity: 1; } }
@keyframes bi-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  #build-indicator .bi-dot, #build-indicator svg { animation: none !important; }
}
`;

  const fmtElapsed = (ms: number): string => {
    let s = Math.floor(ms / 1000);
    if (s < 60) return `${s}s`;
    let m = Math.floor(s / 60);
    s %= 60;
    if (m < 60) return `${m}m ${s < 10 ? "0" : ""}${s}s`;
    const h = Math.floor(m / 60);
    m %= 60;
    return `${h}h ${m < 10 ? "0" : ""}${m}m`;
  };
  const fmtDuration = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`);

  const storedEpoch = (): number | null => {
    try {
      const saved = JSON.parse(localStorage.getItem(EPOCH_KEY) ?? "null") as { epoch?: unknown } | null;
      return typeof saved?.epoch === "number" ? saved.epoch : null;
    } catch {
      return null;
    }
  };

  let state: Snapshot = { run: null, building: false, lastBuildEpoch: storedEpoch() };
  // The dev panel's setting picks how a tab starts; a click switches it for
  // this tab, and survives the reload every build ends with.
  const VIEW_KEY = "forester-build-view-tab";
  const startView = (): boolean => {
    try {
      const tab = sessionStorage.getItem(VIEW_KEY);
      if (tab !== null) return tab === "expanded";
    } catch { /* storage blocked */ }
    return document.documentElement.dataset["buildView"] === "expanded";
  };
  let expanded = startView();
  const rememberView = (): void => {
    try { sessionStorage.setItem(VIEW_KEY, expanded ? "expanded" : "compact"); } catch { /* storage blocked */ }
  };

  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);

  const root = document.createElement("div");
  root.id = "build-indicator";
  const panel = document.createElement("div");
  panel.className = "bi-panel";
  panel.id = "build-indicator-stages";
  panel.setAttribute("role", "list");
  panel.setAttribute("aria-label", "Build stages");
  const pill = document.createElement("button");
  pill.type = "button";
  pill.className = "bi-pill";
  pill.setAttribute("aria-controls", panel.id);
  root.append(panel, pill);
  document.body.append(root);

  // The math-error badge (theme/dev/javascript-source/forester.ts) joins this column, above the pill, so the two
  // are stacked by the column's own gap and can never cover each other: no second hard-coded offset.
  const dockBadges = (): void => {
    for (const badge of document.querySelectorAll<HTMLElement>("body > .katex-failure-badge")) {
      badge.dataset["docked"] = "";
      pill.before(badge);
    }
  };
  new MutationObserver(dockBadges).observe(document.body, { childList: true });
  dockBadges();

  const span = (className: string, text: string): HTMLSpanElement => {
    const el = document.createElement("span");
    el.className = className;
    el.textContent = text;
    return el;
  };

  const timeText = (row: StageRow): string => {
    // Finding a stage cached costs a hash of its inputs: shown when it is not negligible.
    if (row.status === "cached") return row.durationMs !== null && row.durationMs >= 50 ? `cached · ${fmtDuration(row.durationMs)}` : "cached";
    if (row.status === "skipped") return STATUS_LABEL[row.status];
    if (row.status === "running") return row.startedAt === null ? "" : fmtElapsed(Date.now() - row.startedAt);
    return row.durationMs === null ? "" : fmtDuration(row.durationMs);
  };

  /** Stages whose parts are shown; kept across redraws (every second) and builds. */
  const openStages = new Set<string>();
  const CHEVRON = lucide('<path d="m9 18 6-6-6-6"/>', 12);

  /** A stage's parts, each a label, its time and a bar for its share of the stage. */
  const renderParts = (row: StageRow): HTMLElement[] => {
    const total = Math.max(row.durationMs ?? 0, ...row.parts.map((p) => p.durationMs), 1);
    return row.parts.map((part) => {
      const el = document.createElement("div");
      el.className = "bi-part";
      el.setAttribute("role", "listitem");
      el.dataset["kind"] = part.kind;
      if (part.within !== undefined) el.dataset["within"] = part.within;
      el.title = part.within === undefined
        ? `${part.kind === "tool" ? "External tool" : "Step"}: ${part.label}`
        // Inside a tool's run: its own phases, and the programs it ran, summed over jobs it ran in parallel.
        : `${part.kind === "tool" ? `Run by ${part.within}, summed over its parallel jobs` : `Inside ${part.within}`}: ${part.label}`;
      const label = document.createElement("span");
      label.className = "bi-part-label";
      const bar = document.createElement("span");
      bar.className = "bi-part-bar";
      const fill = document.createElement("i");
      fill.style.setProperty("--share", `${Math.min(100, (100 * part.durationMs) / total).toFixed(1)}%`);
      bar.append(fill);
      label.append(span("", part.label), bar);
      el.append(label, span("bi-time", fmtDuration(part.durationMs)));
      return el;
    });
  };

  /** A failure: a short headline (the full text in its tooltip) and the diagnostics, notices dropped. */
  const renderDetail = (detail: string): HTMLElement => {
    const view = failureView(detail);
    const box = document.createElement("div");
    box.className = "bi-detail";
    const head = span("bi-detail-head", view.headline);
    head.title = view.full;
    box.append(head);
    if (view.body !== "") {
      const body = document.createElement("pre");
      body.className = "bi-detail-body";
      body.textContent = view.body;
      box.append(body);
    }
    return box;
  };

  const renderRow = (row: StageRow): HTMLElement[] => {
    const el = document.createElement("div");
    el.className = "bi-row";
    el.setAttribute("role", "listitem");
    el.dataset["status"] = row.status;
    el.title = `${row.name}: ${STATUS_LABEL[row.status]}`;
    const glyph = document.createElement("span");
    glyph.className = "bi-glyph";
    glyph.innerHTML = GLYPH[row.status];
    const open = openStages.has(row.name);
    let name: HTMLElement = span("bi-name", row.name);
    if (row.parts.length > 0) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "bi-toggle";
      toggle.dataset["stage"] = row.name;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", `${row.name}: ${open ? "hide" : "show"} what its time went on`);
      toggle.innerHTML = CHEVRON;
      toggle.append(span("bi-name", row.name));
      toggle.addEventListener("click", () => {
        if (open) openStages.delete(row.name);
        else openStages.add(row.name);
        renderPanel();
      });
      name = toggle;
    }
    el.append(glyph, name, span("bi-time", timeText(row)));
    if (row.detail !== null && row.status === "failed") el.append(renderDetail(row.detail));
    return open ? [el, ...renderParts(row)] : [el];
  };

  /** What the panel last showed, as markup. */
  let drawnPanel = "";

  const renderPanel = (): void => {
    const run = state.run;
    panel.hidden = !expanded;
    pill.setAttribute("aria-expanded", String(expanded));
    if (!expanded) return;
    const head = document.createElement("div");
    head.className = "bi-head bi-muted";
    const total = run?.finishedAt == null
      ? (run === null ? "" : fmtElapsed(Date.now() - run.startedAt))
      : fmtDuration(run.finishedAt - run.startedAt);
    head.append(span("", "Stages"), span("", total));
    const rows = run === null || run.stages.length === 0
      ? [span("bi-muted bi-head", "No build since the dev server started")]
      : run.stages.flatMap(renderRow);
    // Drawn anew only when something shows differently: a button replaced between a press and its release loses the click
    // (and a row under the pointer loses its hover), and a settled build shows the same for as long as it is looked at.
    const shown = [head, ...rows].map((el) => el.outerHTML).join("");
    if (shown === drawnPanel) return;
    drawnPanel = shown;
    // A panel that is drawn anew keeps the focus of its toggle.
    const focused = document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)
      ? document.activeElement.dataset["stage"] ?? null
      : null;
    panel.replaceChildren(head, ...rows);
    if (focused !== null) panel.querySelector<HTMLElement>(`.bi-toggle[data-stage="${focused}"]`)?.focus();
  };

  /**
   * The pill's dot and texts. The elements stay while their classes do and only their text changes (the clock ticks every
   * second): a button whose child is replaced between a press and its release can lose the click.
   */
  const showPill = (texts: readonly (readonly [string, string])[]): void => {
    const shown: readonly (readonly [string, string])[] = [["bi-dot", ""], ...texts];
    const kids = [...pill.children];
    if (kids.length === shown.length && shown.every(([className], i) => kids[i]?.className === className)) {
      for (const [i, [, text]] of shown.entries()) if (kids[i]?.textContent !== text) kids[i]!.textContent = text;
    } else {
      pill.replaceChildren(...shown.map(([className, text]) => span(className, text)));
    }
  };

  const renderPill = (): void => {
    const run = state.run;
    const failed = !state.building && (run?.failed ?? 0) > 0;
    const stale = state.staleFiles ?? [];
    // Older code than the checkout outranks the build's own state: nothing the build shows can be trusted until a restart.
    const buildState = state.building ? "building" : (failed ? "failed" : "built");
    root.dataset["state"] = stale.length > 0 ? "stale" : buildState;
    if (stale.length > 0) {
      showPill([["bi-state", "Restart the dev server"], ["bi-muted", "code changed"]]);
      pill.title = `This server runs older code than the checkout. Changed since it started:\n${stale.join("\n")}`;
      return;
    }
    if (state.building) {
      const since = run === null ? "" : ` ${fmtElapsed(Date.now() - run.startedAt)}`;
      showPill([["bi-state", "Building…"], ["bi-muted", since]]);
    } else if (failed) {
      showPill([["bi-state", `Failed: ${run?.failed ?? 0} stage${run?.failed === 1 ? "" : "s"}`]]);
    } else {
      const ago = state.lastBuildEpoch === null ? "--" : `${fmtElapsed(Date.now() - state.lastBuildEpoch)} ago`;
      showPill([["bi-muted", ago], ["bi-state", "Built"]]);
    }
    pill.title = expanded ? "Hide the stages" : "Show every stage";
  };

  const render = (): void => {
    renderPill();
    renderPanel();
    pinOnce();
  };

  /** The run whose errors are pinned (build-pins.ts): pinned again only when a newer run has finished. */
  let pinned: number | null = null;
  const pinOnce = (): void => {
    const run = state.run;
    if (run === null || run.finishedAt === null || run.finishedAt === pinned || state.building) return;
    pinned = run.finishedAt;
    void pinBuildErrors(run.stages.filter((row) => row.status === "failed").map((row) => row.detail ?? ""), run.failed > 0);
  };
  initBuildPins();

  pill.addEventListener("click", () => {
    expanded = !expanded;
    rememberView();
    render();
  });
  // The dev panel's "Build" setting changes the view on open pages too.
  new MutationObserver(() => {
    expanded = document.documentElement.dataset["buildView"] === "expanded";
    rememberView();
    render();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-build-view"] });

  window.addEventListener("forester:build", (e) => {
    const msg = (e as CustomEvent<SocketMessage>).detail;
    switch (msg.type) {
      case "build_start": {
        state = { ...state, building: true };
        break;
      }
      case "build_done": {
        state = { ...state, building: false, lastBuildEpoch: msg.epoch };
        try { localStorage.setItem(EPOCH_KEY, JSON.stringify({ epoch: msg.epoch })); } catch { /* private mode */ }
        break;
      }
      case "build_run": {
        state = { ...state, run: msg.run };
        break;
      }
      case "server_stale": {
        state = { ...state, staleFiles: msg.files };
        break;
      }
      case "reload":
      case "pages": {
        return;
      }
    }
    render();
  });

  // Elapsed and "ago" times move every second.
  setInterval(render, 1000);
  render();
  void fetch("/__dev/build-status")
    .then((r) => (r.ok ? (r.json() as Promise<Snapshot>) : null))
    .then((snapshot) => {
      if (snapshot === null) return;
      state = { ...snapshot, lastBuildEpoch: snapshot.lastBuildEpoch ?? state.lastBuildEpoch };
      render();
    })
    .catch(() => { /* the socket will bring state */ });
})();
