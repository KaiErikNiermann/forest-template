import connect from "connect";
import * as esbuild from "esbuild";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import chokidar from "chokidar";
import serveStatic from "serve-static";
import { WebSocket, WebSocketServer } from "ws";
import { applyBuildEvent, endRun, PAGE_ASSET_STAGES, PAGES_READY_STAGE, ranStages, startRun, type BuildRun } from "./src/build/build-run";
import { forestEditorMacros } from "./src/build/editor-macros";
import { handleArena } from "./src/symbol-arena/routes";
import { handleLatexCopy, lineParam, openablePath } from "./src/build/latex-copy/routes";
import { viewBundle, type ViewName } from "./src/build/prose/bundle-view";
import { isArgsRequest, planMacroArgs, readMacroArgs, type ArgsRequest, isEntryRequest, planEntry, type EntryRequest, isFieldRequest, isInsertRequest, isTypingRequest, planTyping, type TypingRequest, isMoveRequest, isSpliceRequest, isTargetsRequest, legalInsertions, legalTargets, loadView, nodeWithin, planField, planInsert, planMove, planRemove, planSplice, readFrontmatter, type FieldRequest, type InsertRequest, type MovePlan, type MoveRequest, type SpliceRequest } from "./src/build/prose/load";
import { forestTaxa } from "./src/build/taxa";
import { forestClaims } from "./src/build/addresses";
import { planNewTree, removeNewTree, writeNewTree } from "./src/build/new-tree";
import { renameInForest } from "./src/build/rename";
import { nextAddress } from "@forester/core";
import { DevLanguageServer } from "./src/dev-lsp";
import { projectSources, StaleCode } from "./src/dev-stale";
import { smallestSplice } from "./src/build/prose/text-edit";
import { compileTexPreview } from "./src/build/tex-preview";
import { parseTexCall } from "./src/build/tex-source";
import type { ViewFile } from "./src/build/prose/view";
import { themeBootstrap } from "./src/build/render/shell";
import { recordingsHandler } from "@appulsauce/page-replay";
import { toHtml } from "hast-util-to-html";
import type { BuildEvent } from "./src/build/types";
import { frontmatterInsertIndex, setStyleMeta, setStyleMetaInSubtree } from "./src/build/frontmatter";
import {
  formatSourceSpan, isEditableSourceFile, parseSourceSpan, spliceSource, type SourceSpan, type SpliceResult,
} from "./src/build/source-span";
import { decodedOrNull } from "./src/build/decode";
import { buildProcess } from "./src/build/spawn-build";
import { locationsInSource } from "./src/build/source-links/locate";
import { SOURCE_LINKS, editorCommand } from "./src/build/source-links/config";
import {
  DEV_TOKEN_HEADER, LAN_COOKIE, STYLE_ID_RE, isAllowedHost, isAllowedOrigin, isValidToken, lanCookieOf, lanRedirectTarget, newDevToken,
} from "./src/dev-guard";

// Overridable so several dev servers can run at once (the e2e harness runs one per worker).
const PORT = Number(process.env["DEV_PORT"] ?? 1313);
const WS_PORT = Number(process.env["DEV_WS_PORT"] ?? 35_729);
// LAN mode, for testing on a phone: DEV_LAN_HOST is this machine's LAN address.
// The server then listens on every interface, and a request from anywhere but
// loopback must carry the LAN cookie, which opening the printed `?lan=` URL
// sets (src/dev-guard.ts LAN_COOKIE). DEV_LAN_TOKEN keeps the token across
// restarts. Off unless set.
const LAN_HOST = process.env["DEV_LAN_HOST"] || undefined;
const LAN_TOKEN = LAN_HOST === undefined ? null : (process.env["DEV_LAN_TOKEN"] ?? newDevToken());
const BIND_HOST = LAN_HOST === undefined ? (process.env.BIND_HOST ?? "127.0.0.1") : "0.0.0.0";
const ROOT = path.join(__dirname, "output");
const TREES_ROOT = path.join(__dirname, "trees");
const ASSETS_ROOT = path.join(__dirname, "assets");
const THEME_ROOT = path.join(__dirname, "theme");
const PROJECT_ROOT = __dirname;

// The build normalises forester's output to output/notes/, but forester bakes
// (path-only) links from the last path segment of forest.toml's `url` — e.g. a
// forest published at https://you.github.io/my-forest/ links to /my-forest/…, at
// /notes/ links to /notes/…. `SITE` is that public base segment (default
// "notes"); the server maps the public /SITE/ base onto the internal output/notes/
// so `just serve` works for a forest at any URL. A pathless url (e.g.
// http://localhost/) has no segment and can't be served cleanly — warn and fall
// back to /notes/.
const siteSegmentFromForestToml = (): string => {
  try {
    const toml = fs.readFileSync(path.join(__dirname, "forest.toml"), "utf8");
    const match = /^\s*url\s*=\s*["']([^"']*)["']/m.exec(toml);
    if (!match?.[1]) return "";
    return /([^/]+)\/*$/.exec(new URL(match[1]).pathname)?.[1] ?? "";
  } catch {
    return "";
  }
};
const RAW_SITE_SEGMENT = siteSegmentFromForestToml();
const SITE = RAW_SITE_SEGMENT || "notes";

// Set true in Docker (no build tools available, just serve + reload on output changes)
const SERVE_ONLY = process.env.SERVE_ONLY === "1";

// ---------------------------------------------------------------------------
// Build orchestration
// ---------------------------------------------------------------------------

type BuildStatus = "idle" | "building";
let buildStatus: BuildStatus = "idle";
// The latest build's stages, folded from the events the build writes to fd 3
// (src/build/build-run.ts); null until this server has run one.
let currentRun: BuildRun | null = null;

/**
 * When the output on disk was last built, read from the orchestrator's own stage
 * hashes (a stage rewrites its .hash only when it actually did work).
 *
 * Seeded at startup rather than left null because the badge's other source of
 * truth — localStorage — is unavailable in an embedded context: Chrome partitions
 * storage for a cross-site iframe by top-level site, so a page framed in VS Code's
 * Simple Browser reads an empty bucket and the badge sat at "-- Built" until the
 * next build. The server knows the answer; it should just say so on connect.
 */
const diskBuildEpoch = (): number | null => {
  const candidates = [
    ...(() => {
      try {
        return fs.readdirSync(path.join(__dirname, "build", ".cache"))
          .filter((f) => f.endsWith(".hash"))
          .map((f) => path.join(__dirname, "build", ".cache", f));
      } catch { return []; }
    })(),
    path.join(ROOT, "notes", "index.html"),
  ];
  let newest = 0;
  for (const file of candidates) {
    try { newest = Math.max(newest, fs.statSync(file).mtimeMs); } catch { /* absent */ }
  }
  return newest > 0 ? Math.round(newest) : null;
};

let lastBuildEpoch: number | null = diskBuildEpoch();
let buildInFlight = false;
let buildQueued = false;
let queuedFilter: readonly string[] | null = null;
let outputDebounceTimer: ReturnType<typeof setTimeout> | null = null;

const formatTimestamp = (): string =>
  new Date().toLocaleTimeString("en-GB", { hour12: false });

const broadcast = (data: string): void => {
  console.log(`[ws] broadcasting to ${wss.clients.size} clients: ${data}`);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  }
};

/** Its own source files that changed since this server loaded them (src/dev-stale.ts): it runs older code than the checkout. */
const staleCode = new StaleCode(__dirname);

const broadcastStaleCode = (): void => {
  broadcast(JSON.stringify({ type: "server_stale", files: staleCode.files() }));
};

const broadcastBuildStart = (): void => {
  buildStatus = "building";
  console.log("[build] started");
  broadcast(JSON.stringify({ type: "build_start" }));
};

/** The build's progress, to every page's build badge (quietly: it is sent per stage). */
const broadcastRun = (): void => {
  if (currentRun === null) return;
  const data = JSON.stringify({ type: "build_run", run: currentRun });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(data);
  }
};

/** Fold the build's event stream (one JSON BuildEvent per line) into currentRun. */
const followBuildEvents = (stream: Readable): void => {
  createInterface({ input: stream }).on("line", (line) => {
    if (currentRun === null) return;
    let event: BuildEvent;
    try {
      event = JSON.parse(line) as BuildEvent;
    } catch {
      return; // not an event: ignore rather than lose the build
    }
    currentRun = applyBuildEvent(currentRun, event, Date.now());
    broadcastRun();
    // The pages are in place once publish ends: the page swaps in now, not after the checks and graphs that follow.
    if (event.type === "end" && event.name === PAGES_READY_STAGE && event.outcome !== "failed") sendReload();
  });
};

/** The stages already announced to the page in this run's reload, or null before one was sent. */
let reloadSentFor: readonly string[] | null = null;

/**
 * How many page updates (reloads) this server has announced, and the stages the
 * last one ran. A page knows the version it was served at and each reload's: one
 * that missed a reload (its socket not yet open, or closed while the page was
 * away or the link dropped) learns of it from the version sent when it connects,
 * and catches up, rather than staying behind its files until reloaded by hand.
 */
let pagesVersion = 0;
let lastReloadRan: readonly string[] = [];

const sendReload = (): void => {
  const ran = currentRun === null ? [] : ranStages(currentRun);
  reloadSentFor = ran;
  pagesVersion += 1;
  lastReloadRan = ran;
  // Which stages ran: the page swaps its content in place when only content
  // was rebuilt (src/dev/live-update.ts), and reloads otherwise.
  broadcast(JSON.stringify({ type: "reload", ran, version: pagesVersion }));
};

const broadcastBuildDone = (): void => {
  buildStatus = "idle";
  lastBuildEpoch = Date.now();
  console.log(`[build] done at ${formatTimestamp()}`);
  broadcast(JSON.stringify({ type: "build_done", epoch: lastBuildEpoch }));
  // Reloaded already when publish ended: again only if a stage that changes
  // what pages load ran after that (the swap could not have shown it).
  const sent = reloadSentFor;
  reloadSentFor = null;
  if (sent === null) { sendReload(); reloadSentFor = null; return; }
  const later = (currentRun === null ? [] : ranStages(currentRun)).filter((s) => !sent.includes(s));
  if (later.some((s) => PAGE_ASSET_STAGES.has(s))) { sendReload(); reloadSentFor = null; }
};

// Each build runs in a FRESH subprocess (node --import tsx src/build.ts)
// rather than in-process. The on-disk cache still makes it incremental, but a new process
// always loads the current renderer/stage code — so editing build/renderer
// source can never leave this long-running server rendering with a stale
// in-memory module (which would poison the content-hash cache).
//
// `node --import tsx`, not the tsx binary: the binary re-launches Node with
// only stdin/stdout/stderr, which would drop fd 3, where the build writes its
// stage events (.upstream-issues/tsx-cli-drops-inherited-fds-2026-11-26.md).
const BUILD_EVENTS_FD = 3;

/**
 * Which stages a rebuild should run. `null` means the whole pipeline, which is
 * what a tree edit needs; a theme edit invalidates two stages and nothing else,
 * so those saves are routed through `--only`.
 *
 * Naming a stage that did not actually change is free: the orchestrator is
 * content-hashed, so `bundle-js` reports `cache` when only style.css moved.
 */
type StageFilter = readonly string[] | null;

/** A full build subsumes a scoped one; two scoped builds merge to their union. */
const mergeFilters = (a: StageFilter, b: StageFilter): StageFilter =>
  a === null || b === null ? null : [...new Set([...a, ...b])];

/**
 * Trees the server wrote itself (absolute path → the mtime it left), built at
 * once rather than after the watcher's settle wait and debounce (0.5 s); the
 * watcher's own event for that same write, arriving after, is then skipped.
 */
const ownWrites = new Map<string, number>();
/** Set in host mode: start a build now for a write of the server's own. */
let buildForOwnWrite: (() => void) | null = null;

const wroteTree = (file: string): void => {
  if (buildForOwnWrite === null) return;
  try {
    ownWrites.set(path.resolve(file), fs.statSync(file).mtimeMs);
  } catch {
    return;
  }
  buildForOwnWrite();
};

/** Whether the watcher's event for `file` is a write the server already built for. */
const isOwnWrite = (file: string): boolean => {
  const abs = path.resolve(file);
  const mtime = ownWrites.get(abs);
  if (mtime === undefined) return false;
  ownWrites.delete(abs);
  try {
    return fs.statSync(abs).mtimeMs === mtime;
  } catch {
    return false;
  }
};

/**
 * Each tree's text as the last passing build read it, by real path. A page's spans come from that build, so a
 * failed build's line numbers are mapped back against it (src/dev/build-pins.ts, `GET /__dev/source?file=&built=1`):
 * a page loaded while the build is failing would otherwise compare them against the broken file. Read when a
 * build starts and kept only if it passes; a write landing between the read and forester's own read is covered by
 * the build it queues. Empty until a build passes.
 */
let builtSources: ReadonlyMap<string, string> = new Map();

const readTrees = async (): Promise<ReadonlyMap<string, string>> => {
  const root = fs.realpathSync(TREES_ROOT);
  const names = (await fs.promises.readdir(root, { recursive: true })).filter((name) => name.endsWith(".tree"));
  const texts = await Promise.all(names.map(async (name) => {
    const file = path.join(root, name);
    return [file, await fs.promises.readFile(file, "utf-8").catch(() => null)] as const;
  }));
  return new Map(texts.filter((entry): entry is readonly [string, string] => entry[1] !== null));
};

const runBuild = (only: StageFilter = null): void => {
  if (buildInFlight) {
    queuedFilter = buildQueued ? mergeFilters(queuedFilter, only) : only;
    buildQueued = true;
    return;
  }
  buildInFlight = true;
  reloadSentFor = null;
  currentRun = startRun(Date.now());
  broadcastBuildStart();
  const sources = readTrees().catch((error: unknown) => {
    // The copy of the last passing build stays as it was: a failed build's pins are then placed by an older copy.
    console.warn(`[build] could not read the trees for the build's copy: ${String(error)}`);
    return null;
  });

  let finished = false;
  const finish = (): void => {
    if (finished) return; // "error" and "exit" can both fire — run once
    finished = true;
    buildInFlight = false;
    broadcastBuildDone();
    if (buildQueued) {
      buildQueued = false;
      const next = queuedFilter;
      queuedFilter = null;
      runBuild(next);
    }
  };

  // `--skip-manual` on every automatic rebuild: math-layout drives a headless
  // Chrome over every published page, and a tree save changes pages, so it
  // would re-measure on each keystroke-to-disk. It is advisory and wanted
  // before a push, not in the live loop — `just build` still runs it.
  const build = buildProcess(PROJECT_ROOT, [
    "--skip-manual", "--events-fd", String(BUILD_EVENTS_FD),
    ...(only === null ? [] : ["--only", only.join(",")]),
  ]);
  if (only !== null) console.log(`[build] scoped rebuild: ${only.join(", ")}`);
  const child = spawn(build.command, build.args, {
    cwd: PROJECT_ROOT,
    env: build.env,
    // The build's own logs stream to our console; fd 3 carries its events.
    stdio: ["ignore", "inherit", "inherit", "pipe"],
  });
  const events = child.stdio[BUILD_EVENTS_FD];
  if (events instanceof Readable) followBuildEvents(events);
  child.on("error", (err) => {
    console.error(`[build] failed to spawn: ${err.message}`);
    finish();
  });
  // "close", not "exit": it comes after the event pipe is drained, so the last
  // events (publish's end among them) are folded in before the run is closed.
  child.on("close", (code) => {
    if (code !== 0) console.error(`[build] subprocess exited with code ${code}`);
    if (currentRun !== null) currentRun = endRun(currentRun, Date.now(), code);
    // Kept before the run is announced, so a page that asks on hearing of it gets this build's sources.
    void sources.then((read) => {
      if (code === 0 && read !== null) builtSources = read;
      broadcastRun();
    }).catch((error: unknown) => {
      console.error(`[build] announcing the run failed: ${String(error)}`);
    }).finally(finish); // Always: a run never finished leaves buildInFlight set, and no build starts again.
  });
};

// ---------------------------------------------------------------------------
// Client-side dev script
// ---------------------------------------------------------------------------

// Per-session secret for the state-changing /__dev/* routes: embedded in the
// injected script below, sent back in a custom header (see src/dev-guard.ts).
const DEV_TOKEN = newDevToken();

// String.raw is REQUIRED here: the emitted browser script contains `<\/script>` and
// regex literals like /\/notes\//, whose backslashes must survive verbatim.
const DEV_SCRIPT = String.raw`<script>
(function() {
  if (${JSON.stringify(["localhost", "127.0.0.1", ...(LAN_HOST === undefined ? [] : [LAN_HOST])])}.indexOf(location.hostname) === -1) return;

  // The build badge is its own module (src/dev/build-status.ts); this
  // script owns the socket and hands every message on as a DOM event.
  var wsUrl = "ws://" + location.hostname + ":${WS_PORT}";

  // Reloading mid-edit is how the styling UI loses work: writing a style kicks
  // off the very build whose reload would then cancel the drag in progress and
  // discard anything not yet committed. So ask the UI whether it's mid-flight
  // and hold the reload until it goes quiet (capped, so a wedged flag can't
  // pin the page on stale output forever).
  var RELOAD_POLL = 400;
  var RELOAD_MAX_WAIT = 60000;
  var reloadPending = false;

  // NB: named to not collide with the styleUi script element below — one scope.
  // Every dev module that can be mid-edit publishes a gate (window.__styleUi,
  // window.__sourceEdit); the reload waits while any of them is busy.
  function getStyleUi() {
    var gates = [window.__styleUi, window.__sourceEdit].filter(function(g) {
      return g && typeof g.busy === "function";
    });
    if (gates.length === 0) return null;
    return {
      busy: function() { return gates.some(function(g) { return g.busy(); }); },
      notify: function(msg) { gates.forEach(function(g) { if (typeof g.notify === "function") g.notify(msg); }); },
      flush: function() { gates.forEach(function(g) { if (typeof g.flush === "function") g.flush(); }); },
    };
  }

  // Reloading is the point of this socket, so every failure path here must end
  // in a reload: the caller's catch swallows throws, which would otherwise turn
  // any bug in the gate into a silently dead hot reload.
  // After a build: swap the content in place when only content was rebuilt
  // (src/dev/live-update.ts), else, or when that fails, reload.
  // The page update this page has finished showing (a reload's page starts at
  // the one it was served at): what a test waits on, since a move or an insert
  // is drawn before its rebuild, and the rebuild's swap can land after that.
  function applyBuild(ran) {
    var version = shown;
    var live = window.__liveUpdate;
    if (typeof live !== "function") { location.reload(); return; }
    live(ran).then(function(ok) {
      if (!ok) { location.reload(); return; }
      window.__pagesShown = Math.max(window.__pagesShown || 0, version);
    }, function() { location.reload(); });
  }

  function requestReload(ran) {
    try {
      var ui = getStyleUi();
      if (!ui || !ui.busy()) { applyBuild(ran); return; }
      if (reloadPending) return;
      reloadPending = true;
      if (typeof ui.notify === "function") ui.notify("built — reloading once you pause");
      var waited = 0;
      var timer = setInterval(function() {
        waited += RELOAD_POLL;
        var cur = null;
        try { cur = getStyleUi(); } catch(_) {}
        if (cur && cur.busy() && waited < RELOAD_MAX_WAIT) return;
        clearInterval(timer);
        try { if (cur && typeof cur.flush === "function") cur.flush(); } catch(_) {}
        reloadPending = false;
        applyBuild(ran);
      }, RELOAD_POLL);
    } catch(_) {
      location.reload();
    }
  }

  // The page update this page shows (server.ts pagesVersion): the one it was
  // served at, then each reload's. A newer one on connecting is a reload this
  // page missed while its socket was down: it is applied then, as the reload
  // would have been (a full reload when more than one was missed).
  var shown = typeof window.__pagesServed === "number" ? window.__pagesServed : 0;
  window.__pagesShown = shown;

  function wsConnect() {
    var ws = new WebSocket(wsUrl);
    ws.onmessage = function(e) {
      try {
        var msg = JSON.parse(e.data);
        window.dispatchEvent(new CustomEvent("forester:build", { detail: msg }));
        if (msg.type === "reload") {
          if (typeof msg.version === "number") shown = msg.version;
          requestReload(msg.ran);
          return;
        }
        if (msg.type === "pages" && typeof msg.version === "number" && msg.version > shown) {
          var one = msg.version === shown + 1;
          shown = msg.version;
          requestReload(one ? msg.ran : undefined);
        }
      } catch(_) {}
    };
    ws.onclose = function() { setTimeout(wsConnect, 2000); };
  }
  wsConnect();

  // --- artifact paste (Phase 3): CTRL+V an image → confirm → inject or copy ---
  function showToast(msg, ok) {
    var t = document.createElement("div");
    t.textContent = msg;
    t.style.cssText = "position:fixed;bottom:48px;right:12px;z-index:99999;max-width:42ch;"
      + "padding:8px 12px;border-radius:6px;font:12px/1.45 system-ui,sans-serif;"
      + "color:#fff;background:" + (ok === false ? "rgba(153,27,27,0.92)" : "rgba(22,101,52,0.92)")
      + ";box-shadow:0 6px 20px rgba(0,0,0,0.35);backdrop-filter:blur(4px);"
      + "transition:opacity .3s;opacity:0;";
    document.body.appendChild(t);
    requestAnimationFrame(function() { t.style.opacity = "1"; });
    setTimeout(function() { t.style.opacity = "0"; setTimeout(function() { t.remove(); }, 350); }, 4200);
  }

  var MIME_EXT = { "image/png":"png","image/jpeg":"jpg","image/gif":"gif","image/webp":"webp","image/svg+xml":"svg","image/avif":"avif" };
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function closeAttachDialog() { var ex = document.getElementById("artifact-attach-dialog"); if (ex) ex.remove(); }

  function postAttach(file, tree, name, inject) {
    var qs = "tree=" + encodeURIComponent(tree) + "&name=" + encodeURIComponent(name) + "&inject=" + (inject ? "1" : "0");
    return fetch("/__dev/attach?" + qs, { method: "POST", headers: { "Content-Type": file.type, "X-Forester-Dev-Token": window.__devToken }, body: file })
      .then(function(r) { if (!r.ok) return r.text().then(function(t) { throw new Error(t || ("HTTP " + r.status)); }); return r.json(); });
  }
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t);
    return Promise.resolve();
  }
  function embedSnippet(j) { return "\embed{image}{#artifact:" + j.key + "}{}"; }

  function showAttachDialog(file, tree, ext, defaultName) {
    closeAttachDialog();
    var card = document.createElement("div");
    card.id = "artifact-attach-dialog";
    card.style.cssText = "position:fixed;bottom:48px;right:12px;z-index:100000;width:300px;"
      + "padding:12px 14px;border-radius:8px;font:12px/1.5 system-ui,sans-serif;color:#e5e7eb;"
      + "background:rgba(17,24,39,0.96);border:1px solid rgba(255,255,255,0.12);"
      + "box-shadow:0 10px 30px rgba(0,0,0,0.45);backdrop-filter:blur(6px);";

    var title = document.createElement("div");
    title.textContent = "Attach to trees/" + tree + ".tree";
    title.style.cssText = "font-weight:600;margin-bottom:8px;";

    var input = document.createElement("input");
    input.type = "text"; input.value = defaultName + "." + ext; input.spellcheck = false;
    input.style.cssText = "width:100%;box-sizing:border-box;padding:5px 7px;margin-bottom:4px;"
      + "border-radius:5px;border:1px solid rgba(255,255,255,0.18);background:rgba(0,0,0,0.35);"
      + "color:#e5e7eb;font:12px/1.4 ui-monospace,monospace;";

    var hint = document.createElement("div");
    hint.textContent = "name or folder/path — drives the file-tree grouping";
    hint.style.cssText = "color:rgba(229,231,235,0.5);margin-bottom:10px;font-size:11px;";

    var row = document.createElement("div");
    row.style.cssText = "display:flex;gap:6px;justify-content:flex-end;";
    function mkBtn(label, primary) {
      var b = document.createElement("button");
      b.type = "button"; b.textContent = label;
      b.style.cssText = "padding:5px 10px;border-radius:5px;cursor:pointer;font:12px system-ui,sans-serif;"
        + "border:1px solid rgba(255,255,255,0.18);"
        + (primary ? "background:#16a34a;color:#fff;border-color:#16a34a;" : "background:rgba(255,255,255,0.06);color:#e5e7eb;");
      return b;
    }
    var injectBtn = mkBtn("Inject", true), copyBtn = mkBtn("Copy", false), cancelBtn = mkBtn("Cancel", false);

    var busy = false;
    function run(inject) {
      if (busy) return; busy = true;
      injectBtn.disabled = copyBtn.disabled = true;
      postAttach(file, tree, input.value.trim(), inject).then(function(j) {
        closeAttachDialog();
        if (inject) {
          if (j.injected) {
            // Declaration is in the frontmatter; hand back the \embed snippet so the
            // author can drop the image inline wherever they want it.
            copyText(embedSnippet(j)).then(function() {
              showToast((j.alreadyPresent ? "Already attached: " : "Injected ") + j.key
                + " \u2192 " + (j.targetFile || ("trees/" + tree + ".tree"))
                + " \u2014 \embed snippet copied (paste to show it inline)"
                + (j.alreadyPresent ? "" : "; reload the tree if open in your editor."), true);
            });
          } else {
            copyText(j.declaration + "\n" + j.refSnippet).then(function() {
              showToast("Couldn't inject (" + (j.injectReason || "?") + ") \u2014 declaration copied instead.", false);
            });
          }
        } else {
          copyText(j.declaration + "\n" + j.refSnippet + "\n" + embedSnippet(j)).then(function() {
            showToast("Saved " + j.key + " \u2014 declaration + \embed snippet copied to clipboard.", true);
          });
        }
      }).catch(function(err) { closeAttachDialog(); showToast("Attach failed: " + (err && err.message ? err.message : err), false); });
    }
    injectBtn.addEventListener("click", function() { run(true); });
    copyBtn.addEventListener("click", function() { run(false); });
    cancelBtn.addEventListener("click", function() { closeAttachDialog(); });

    row.appendChild(cancelBtn); row.appendChild(copyBtn); row.appendChild(injectBtn);
    card.appendChild(title); card.appendChild(input); card.appendChild(hint); card.appendChild(row);
    document.body.appendChild(card);
    input.focus(); input.select();
    input.addEventListener("keydown", function(ev) {
      if (ev.key === "Enter") { ev.preventDefault(); run(true); }
      else if (ev.key === "Escape") { ev.preventDefault(); closeAttachDialog(); }
    });
  }

  document.addEventListener("paste", function(e) {
    var items = (e.clipboardData && e.clipboardData.items) || [];
    var file = null;
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === "file" && items[i].type.indexOf("image/") === 0) { file = items[i].getAsFile(); break; }
    }
    if (!file) return;
    e.preventDefault();
    var m = location.pathname.match(/\/${SITE}\/([^/]+)\//);
    var tree = m ? m[1] : "";
    if (!tree) { showToast("Can't tell which tree this page is \u2014 paste on a /${SITE}/<id>/ page.", false); return; }
    var ext = MIME_EXT[file.type] || "png";
    var d = new Date();
    showAttachDialog(file, tree, ext, "paste-" + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()));
  });

  // Load the dev-only browser modules (served by the dev server): the table/figure
  // styling UI, and the theme toolbar. They're type-stripped, not templated, so hand
  // style-ui the public base segment it needs to pull the tree id out of the URL
  // (SITE comes from the forest.toml url).
  window.__devSite = "${SITE}";
  // Per-session token the dev modules send in a header on every state-changing
  // /__dev/* request; a page on another origin never sees it.
  window.__devToken = "${DEV_TOKEN}";
  // The absolute checkout path, for source-links.ts to build editor URIs from
  // (vscode://file needs an absolute path). It is handed over here, at serve time
  // and on loopback only, rather than published in source-map.json — nothing in
  // output/ should carry a path off this machine.
  window.__devRoot = "${PROJECT_ROOT}";
  // theme-ui is not in this list: injectDevScript puts it in <head> (see there).
  ["style-ui", "source-edit", "build-status", "live-update", "page-debug"].forEach(function(name) {
    var s = document.createElement("script");
    s.src = "/__dev/" + name + ".js";
    document.body.appendChild(s);
  });
})();
</script>`;

// ---------------------------------------------------------------------------
// HTTP + WebSocket servers
// ---------------------------------------------------------------------------

const app = connect();

const forbid = (res: ServerResponse, why: string): void => {
  res.statusCode = 403;
  res.end(`Forbidden: ${why}`);
};

// First middleware: every request must carry a loopback Host on our own port
// (defeats DNS rebinding, which would otherwise also expose the token embedded
// in the pages), and every /__dev/* request must have no Origin or our own.
app.use((req, res: ServerResponse, next) => {
  if (!isAllowedHost(req.headers.host, PORT, LAN_HOST)) { forbid(res, "bad Host"); return; }
  if ((req.url ?? "/").startsWith("/__dev/") && !isAllowedOrigin(req.headers.origin, PORT, LAN_HOST)) { forbid(res, "bad Origin"); return; }
  if (isLoopback(req.socket.remoteAddress ?? undefined)) { next(); return; }
  // From the LAN (LAN mode only): `?lan=<token>` once sets the cookie, then every request carries it.
  const { pathOnly, query } = getPathAndQuery(req.url ?? "/");
  const params = new URLSearchParams(query);
  const presented = params.get("lan");
  if (LAN_TOKEN !== null && presented !== null && isValidToken(presented, LAN_TOKEN)) {
    params.delete("lan");
    const rest = params.toString();
    res.statusCode = 302;
    res.setHeader("Set-Cookie", `${LAN_COOKIE}=${LAN_TOKEN}; Path=/; HttpOnly; SameSite=Lax`);
    res.setHeader("Location", lanRedirectTarget(pathOnly, rest));
    res.end();
    return;
  }
  if (!isTrustedPeer(req)) { forbid(res, "open the LAN URL the dev server printed (with ?lan=)"); return; }
  next();
});
// /__dev/quiver/… — the vendored q.uiver editor (vendor/quiver, see its README),
// loaded in an iframe by the in-page diagram editor (src/dev/source-edit/quiver.ts).
// Its KaTeX/ directory is the notes' own katex package rather than a second copy.
// Loopback-only, like every dev route; read-only files, so no token.
const QUIVER_ROOT = path.join(PROJECT_ROOT, "vendor", "quiver", "src");
const KATEX_DIST = path.join(PROJECT_ROOT, "node_modules", "katex", "dist");
app.use("/__dev/quiver", (req, res: ServerResponse, next) => {
  if (!isTrustedPeer(req)) { res.statusCode = 403; res.end("Forbidden"); return; }
  next();
});
app.use("/__dev/quiver/KaTeX", serveStatic(KATEX_DIST, { index: false }));
app.use("/__dev/quiver", serveStatic(QUIVER_ROOT, { index: ["index.html"] }));

// The socket only pushes build status, but a foreign page could still watch it,
// so it gets the same Host / Origin checks as the HTTP side.
const wss = new WebSocketServer({
  host: BIND_HOST,
  port: WS_PORT,
  verifyClient: (info: { origin: string; req: IncomingMessage }) =>
    isAllowedHost(info.req.headers.host, WS_PORT, LAN_HOST) && isAllowedOrigin(info.origin || undefined, PORT, LAN_HOST) && isTrustedPeer(info.req),
});

console.log(`Live reload WebSocket server on port ${WS_PORT}`);

wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "pages", version: pagesVersion, ran: lastReloadRan }));
  if (staleCode.files().length > 0) ws.send(JSON.stringify({ type: "server_stale", files: staleCode.files() }));
  if (currentRun !== null) ws.send(JSON.stringify({ type: "build_run", run: currentRun }));
  if (buildStatus === "building") {
    ws.send(JSON.stringify({ type: "build_start" }));
  } else if (lastBuildEpoch) {
    ws.send(JSON.stringify({ type: "build_done", epoch: lastBuildEpoch }));
  }
});

// ---------------------------------------------------------------------------
// File watchers
// ---------------------------------------------------------------------------

/**
 * Whether a watched path is a dotfile (an editor's temporary `.x.tree.source-edit`,
 * a `.DS_Store`). Only the file's own name counts: a dot directory above the
 * forest (a checkout under `.scratch/` or `~/.cache/`) must not hide every file.
 */
const isDotfile = (filePath: string): boolean => path.basename(filePath).startsWith(".");

if (SERVE_ONLY) {
  // Docker / serve-only mode: just watch output and debounce into a single reload
  console.log("[mode] serve-only (SERVE_ONLY=1)");

  const outputWatcher = chokidar.watch(ROOT, {
    ignored: isDotfile,
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
  });

  const scheduleReload = (_filePath: string): void => {
    if (buildStatus !== "building") broadcastBuildStart();
    if (outputDebounceTimer) clearTimeout(outputDebounceTimer);
    outputDebounceTimer = setTimeout(() => {
      broadcastBuildDone();
    }, 1500);
  };

  outputWatcher.on("change", scheduleReload);
  outputWatcher.on("add", scheduleReload);
} else {
  // Host mode: watch trees, run build ourselves
  console.log("[mode] full (watching trees, building automatically)");

  let sourceDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  const sourceWatcher = chokidar.watch(TREES_ROOT, {
    ignored: isDotfile,
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 },
  });

  buildForOwnWrite = (): void => {
    if (sourceDebounceTimer) { clearTimeout(sourceDebounceTimer); sourceDebounceTimer = null; }
    runBuild();
  };

  const onSourceChange = (file: string): void => {
    if (isOwnWrite(file)) { console.log(`[watch] built already: ${path.relative(PROJECT_ROOT, file)} (the server's own write)`); return; }
    // Debounce rapid saves (e.g. multiple tree files changed at once)
    if (sourceDebounceTimer) clearTimeout(sourceDebounceTimer);
    sourceDebounceTimer = setTimeout(() => {
      sourceDebounceTimer = null;
      runBuild();
    }, 300);
  };

  sourceWatcher.on("change", onSourceChange);
  sourceWatcher.on("add", onSourceChange);
  // A deleted tree must leave the site too.
  sourceWatcher.on("unlink", onSourceChange);

  // The theme is not under trees/, so a stylesheet save used to change nothing
  // at all: output/notes/style.css is written by the theme-sync stage, and
  // nothing was triggering it. Watch theme/ too, and run only the stages that
  // a theme edit can invalidate.
  //
  // theme/forester.js and theme/style.css MUST stay ignored — they are the
  // outputs of bundle-js and bundle-css, so watching them would make every
  // theme build trigger the next one.
  let themeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let themeStages: readonly string[] = [];

  const themeWatcher = chokidar.watch(THEME_ROOT, {
    ignored: (filePath: string): boolean =>
      path.basename(filePath).startsWith(".") ||
      filePath.includes(`${path.sep}node_modules${path.sep}`) ||
      filePath === path.join(THEME_ROOT, "forester.js") ||
      filePath === path.join(THEME_ROOT, "style.css"),
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 },
  });

  const onThemeChange = (filePath: string): void => {
    // A stylesheet edit needs re-bundling and then copying; anything else under
    // theme/ may be browser-bundle source and needs bundle-js first. Both
    // bundlers are content-hashed, so the one that was not the edit caches.
    const stages = filePath.endsWith(".css")
      ? ["bundle-css", "theme-sync"]
      : ["bundle-js", "bundle-css", "theme-sync"];
    themeStages = [...new Set([...themeStages, ...stages])];
    if (themeDebounceTimer) clearTimeout(themeDebounceTimer);
    themeDebounceTimer = setTimeout(() => {
      themeDebounceTimer = null;
      const pending = themeStages;
      themeStages = [];
      runBuild(pending);
    }, 300);
  };

  themeWatcher.on("change", onThemeChange);
  themeWatcher.on("add", onThemeChange);
}

// The code this process loaded at start: server.ts and the modules it imports (so not the trees, the theme
// or the tests, and not src/dev/*, which is bundled anew on every request). An edit to one leaves the server
// on older code; the build indicator then says to restart (src/dev-stale.ts).
chokidar.watch([...projectSources(Object.keys(require.cache), PROJECT_ROOT)], {
  persistent: true,
  ignoreInitial: true,
  awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 },
}).on("all", (event, file) => {
  // A move or delete (the scripts/ to src/ move that first left a server stale) is an unlink, not a change.
  if (event !== "change" && event !== "unlink") return;
  if (!staleCode.note(file)) return;
  console.log(`[stale] ${path.relative(PROJECT_ROOT, file)} ${event === "unlink" ? "moved or deleted" : "changed"}: this server runs older code, restart it`);
  broadcastStaleCode();
});

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

const getPathAndQuery = (requestUrl: string): { pathOnly: string; query: string } => {
  const [pathOnly, ...queryParts] = requestUrl.split("?");
  const query = queryParts.length > 0 ? `?${queryParts.join("?")}` : "";
  return { pathOnly: pathOnly || "/", query };
};

const toSafeRelativePath = (urlPath: string): string | null => {
  const withoutLeadingSlash = urlPath.replace(/^\/+/, "");
  const normalized = path.posix.normalize(withoutLeadingSlash);
  if (normalized.startsWith("..") || path.isAbsolute(normalized)) return null;
  return normalized;
};

// The theme toolbar sets stored viewing options (content alignment) as an
// attribute on <html> plus their CSS. Loaded from the end of <body> it would run
// after first paint, so every page painted the default layout and then jumped.
// As a blocking classic script in <head> it applies them before anything paints;
// it defers its own panel to DOMContentLoaded.
const THEME_UI_HEAD = `<script src="/__dev/theme-ui.js"></script>`;

const injectDevScript = (rawHtml: string): string => {
  const html = rawHtml.includes("</head>") ? rawHtml.replace("</head>", `${THEME_UI_HEAD}</head>`) : rawHtml;
  // The page update this page is served at, read by DEV_SCRIPT (pagesVersion).
  const script = `<script>window.__pagesServed = ${pagesVersion};</script>${DEV_SCRIPT}`;
  if (html.includes("</body>")) return html.replace("</body>", `${script}</body>`);
  if (html.includes("</head>")) return html.replace("</head>", `${script}</head>`);
  return `${html}${script}`;
};

// Public-base → internal-base remap. Forester bakes links under /SITE/ (from
// forest.toml's url), but the files live at output/notes/. Rewrite the incoming
// /SITE/… path to /notes/… so every downstream handler (all written against
// /notes/) works for a forest served at any URL. No-op when SITE is already
// "notes". Only /SITE/-prefixed paths are touched, so server-internal routes
// (/__dev/…) are left alone.
if (SITE !== "notes") {
  const base = `/${SITE}`;
  app.use((req, _res, next) => {
    const u = req.url ?? "/";
    if (u === base) req.url = "/notes/";
    else if (u.startsWith(`${base}/`) || u.startsWith(`${base}?`)) {
      req.url = `/notes${u.slice(base.length)}`;
    }
    next();
  });
}

// Directory index resolution
app.use((req, _res, next) => {
  const requestUrl = req.url ?? "/";
  const { pathOnly, query } = getPathAndQuery(requestUrl);

  if (!pathOnly.endsWith("/")) { next(); return; }

  const safeDirectory = toSafeRelativePath(pathOnly);
  if (safeDirectory === null) { next(); return; }

  const indexHtml = path.join(ROOT, safeDirectory, "index.html");
  const indexXml = path.join(ROOT, safeDirectory, "index.xml");

  if (fs.existsSync(indexHtml)) {
    req.url = `${pathOnly}index.html${query}`;
  } else if (fs.existsSync(indexXml)) {
    req.url = `${pathOnly}index.xml${query}`;
  }

  next();
});

// HTML injection
app.use((req, res: ServerResponse, next) => {
  const requestUrl = req.url ?? "/";
  const { pathOnly } = getPathAndQuery(requestUrl);

  if (!pathOnly.endsWith(".html")) { next(); return; }

  const safePath = toSafeRelativePath(pathOnly);
  if (safePath === null) { res.statusCode = 400; res.end("Bad request"); return; }

  const filePath = path.join(ROOT, safePath);
  if (!fs.existsSync(filePath)) { next(); return; }

  const html = fs.readFileSync(filePath, "utf8");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(injectDevScript(html));
});

// Redirect / to the forest's public base (/SITE/).
app.use((req, res: ServerResponse, next) => {
  if (req.url === "/" || req.url === "") {
    res.writeHead(302, { Location: `/${SITE}/` });
    res.end();
    return;
  }
  next();
});

// ---------------------------------------------------------------------------
// Dev-mode artifact upload  (Phase 2/3 — assisted paste)
//
// POST /__dev/attach?tree=<id>&name=<key>[&inject=1]  with the raw image bytes
// as the body. Writes the image into assets/<tree>/<key>.<ext> and returns the
// ready-to-paste artifact declaration + inline-ref snippet. With inject=1 it ALSO
// splices the \meta{artifact-file:…} line into the frontmatter of trees/<id>.tree
// (Phase 3), which the trees/ watcher then rebuilds; without it the tree is left
// untouched (Phase 2) and the asset is planted by the next normal build. The
// <key> may contain "/" to nest the artifact under folders in the file-tree view.
// Loopback-only.
// ---------------------------------------------------------------------------

const EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif",
  "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif",
};
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// Keep filenames to a safe charset and prevent path traversal in the tree/name segments.
const sanitizeSegment = (s: string): string =>
  s.replaceAll(/[^a-zA-Z0-9._-]/g, "-").replace(/^[.]+/, "").slice(0, 64);

// A "/"-separated key: sanitize each segment (blocking traversal) but keep the
// slashes so the artifact nests under folders in the rendered file-tree.
const sanitizeKeyPath = (name: string): string =>
  name.split("/").map(sanitizeSegment).filter((s) => s.length > 0).join("/");

const isLoopback = (remote: string | undefined): boolean =>
  remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";

/** A request from this machine, or (in LAN mode) one carrying the LAN cookie. */
const isTrustedPeer = (req: IncomingMessage): boolean =>
  isLoopback(req.socket.remoteAddress ?? undefined)
  || (LAN_TOKEN !== null && isValidToken(lanCookieOf(req.headers.cookie), LAN_TOKEN));

// State-changing / launching routes also need the per-session token.
const hasDevToken = (req: { headers: Record<string, string | string[] | undefined> }): boolean => {
  const value = req.headers[DEV_TOKEN_HEADER];
  return isValidToken(typeof value === "string" ? value : undefined, DEV_TOKEN);
};

// Frontmatter-only insertion: forester treats a \meta inside rendered content as a
// hard error, so injected lines must land in the leading frontmatter run. The
// region scan is brace-aware — see src/build/frontmatter.ts.

app.use((req, res: ServerResponse, next) => {
  const { pathOnly, query } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/attach") { next(); return; }
  if (req.method !== "POST") { res.statusCode = 405; res.end("Method Not Allowed"); return; }
  if (!isTrustedPeer(req)) { res.statusCode = 403; res.end("Forbidden"); return; }
  if (!hasDevToken(req)) { forbid(res, "missing or bad dev token"); return; }

  const mime = (req.headers["content-type"] ?? "").split(";")[0]!.trim();
  const ext = EXT_BY_MIME[mime];
  if (!ext) { res.statusCode = 415; res.end(`Unsupported image type: ${mime || "(none)"}`); return; }

  const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
  const tree = sanitizeSegment(params.get("tree") ?? "") || "misc";

  const chunks: Buffer[] = [];
  let total = 0;
  req.on("data", (c: Buffer) => {
    total += c.length;
    if (total > MAX_UPLOAD_BYTES) { res.statusCode = 413; res.end("Payload too large"); req.destroy(); return; }
    chunks.push(c);
  });
  req.on("error", () => { if (!res.writableEnded) { res.statusCode = 500; res.end("Upload error"); } });
  req.on("end", () => {
    if (res.writableEnded) return;
    const body = Buffer.concat(chunks);
    if (body.length === 0) { res.statusCode = 400; res.end("Empty body"); return; }

    // Path-keyed name → display key (folders preserved). The ext is authoritative
    // from the MIME; strip one the author may have typed into the name.
    // eslint-disable-next-line security/detect-non-literal-regexp -- built from the hardcoded EXT_BY_MIME const
    const stripExt = new RegExp(String.raw`\.(?:${Object.values(EXT_BY_MIME).join("|")})$`, "i");
    const keyBase = sanitizeKeyPath((params.get("name") ?? "").replace(stripExt, ""))
      || `paste-${formatTimestamp().replaceAll(':', "")}`;
    const dir = path.posix.dirname(keyBase);            // "." when flat
    const baseName = path.posix.basename(keyBase);
    const idealKey = dir === "." ? `${baseName}.${ext}` : `${dir}/${baseName}.${ext}`;

    const json = (extra: Record<string, unknown>, key: string): void => {
      const relPath = path.posix.join("assets", tree, key);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        relPath, key,
        declaration: String.raw`\meta{artifact-file:${key}}{\route-asset{${relPath}}}`,
        refSnippet: String.raw`\link{#artifact:${key}}{↗}`,
        ...extra,
      }));
    };

    // Resolve the inject target (if requested) up-front so idempotency can run.
    const wantInject = params.get("inject") === "1";
    let targetAbs: string | null = null;
    let targetFile: string | undefined;
    if (wantInject) {
      const safeRel = toSafeRelativePath(`${tree}.tree`);
      const abs = safeRel ? path.join(TREES_ROOT, `${tree}.tree`) : null;
      if (abs && fs.existsSync(abs)) { targetAbs = abs; targetFile = `trees/${tree}.tree`; }
    }

    // Idempotent fast-path: the tree already declares this exact key — don't write a
    // second asset (which would collision-rename) or duplicate the meta line.
    if (targetAbs && fs.readFileSync(targetAbs, "utf8").includes(`artifact-file:${idealKey}}`)) {
      json({ injected: true, alreadyPresent: true, injectReason: "", targetFile }, idealKey);
      return;
    }

    // New artifact: write the asset (collision-renamed to a unique on-disk name).
    const destDir = path.join(ASSETS_ROOT, tree, dir === "." ? "" : dir);
    fs.mkdirSync(destDir, { recursive: true });
    let finalBase = `${baseName}.${ext}`;
    let collision = 1;
    while (fs.existsSync(path.join(destDir, finalBase))) {
      finalBase = `${baseName}-${collision}.${ext}`;
      collision += 1;
    }
    fs.writeFileSync(path.join(destDir, finalBase), body);
    const key = dir === "." ? finalBase : `${dir}/${finalBase}`;

    let injected = false, injectReason = "";
    if (wantInject && targetAbs) {
      const lines = fs.readFileSync(targetAbs, "utf8").split(/\r?\n/);
      const at = frontmatterInsertIndex(lines);
      lines.splice(at, 0, String.raw`\meta{artifact-file:${key}}{\route-asset{${path.posix.join("assets", tree, key)}}}`);
      fs.writeFileSync(targetAbs, lines.join("\n"));
      injected = true;
      console.log(`[attach] injected into ${targetFile} at line ${at + 1}`);
    } else if (wantInject) {
      injectReason = `source tree trees/${tree}.tree not found`;
    }

    console.log(`[attach] wrote assets/${tree}/${key}${wantInject ? ` (injected=${injected})` : ""}`);
    json({ injected, alreadyPresent: false, injectReason, targetFile }, key);
  });
});

// ---------------------------------------------------------------------------
// Dev-mode block styling  (tables & figures)
//
// POST /__dev/style?tree=<id>&id=<style-id>  with the style string as the body
// (e.g. "align=center width=70 cols=120,80"). Append/replace (or delete, when the
// body is empty) the `\meta{style:<style-id>}{…}` line in the frontmatter of the
// tree file that owns <id> — the file itself, or, for a page that is an inline
// subtree, the enclosing file tree (see ownerTreeFile).
// A single frontmatter *command* edit keyed by an exact id — no body parsing.
// The command is a line span rather than a line: the formatter is free to reflow
// `\meta{style:x}{width=86}` across three lines, and rewriting only its opener
// would strand the value in content (see src/build/frontmatter.ts).
// Loopback-only.
// ---------------------------------------------------------------------------

// A page's URL segment names a *tree*, and a tree is not always a *file*: an
// inline `\subtree[<id>]{…}` gets a page of its own but has no trees/<id>.tree.
// Frontmatter written while focused on such a page still has to land somewhere,
// so resolution walks outward — the file itself (anywhere under trees/, incl.
// references/), else the file whose source declares the subtree, i.e. the
// enclosing file tree.
//
// Finding the file is only half of it, and getting the other half wrong is
// silent. `styleFor` walks up the ancestor chain OF THE DOCUMENT BEING RENDERED
// (render/index-pass.ts), and forester emits one document per tree: on
// /notes/<subtree>/ the root IS the subtree, so the enclosing file's frontmatter
// is not in that document at all and a meta written there is never read. The
// style then applies on the file's page and vanishes on the subtree's own — the
// write succeeds, the toast says so, and the width does nothing. So a subtree's
// style is written into the subtree's OWN frontmatter, inside its `\subtree`
// body (setStyleMetaInSubtree); `viaSubtree` is what selects that.

const listTreeFiles = (dir: string, out: string[] = []): string[] => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) listTreeFiles(p, out);
    else if (entry.isFile() && entry.name.endsWith(".tree")) out.push(p);
  }
  return out;
};

const subtreeDeclRe = (id: string): RegExp =>
  // eslint-disable-next-line security/detect-non-literal-regexp -- id is sanitizeSegment'd, then regex-escaped
  new RegExp(String.raw`\\subtree\s*\[\s*${id.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}\s*\]`);

/** subtree id → declaring file; re-validated on hit, so a moved subtree re-scans. */
const subtreeOwnerCache = new Map<string, string>();

interface OwnerTree {
  readonly abs: string;
  /** Repo-relative path, for logs and the client toast. */
  readonly rel: string;
  /** True when `id` is an inline subtree and this is its enclosing file tree. */
  readonly viaSubtree: boolean;
}

const ownerTreeFile = (id: string): OwnerTree | null => {
  const at = (abs: string, viaSubtree: boolean): OwnerTree => ({
    abs,
    rel: path.posix.join("trees", path.relative(TREES_ROOT, abs).split(path.sep).join("/")),
    viaSubtree,
  });

  const direct = path.join(TREES_ROOT, `${id}.tree`);
  if (fs.existsSync(direct)) return at(direct, false);

  const re = subtreeDeclRe(id);
  const cached = subtreeOwnerCache.get(id);
  if (cached && fs.existsSync(cached) && re.test(fs.readFileSync(cached, "utf8"))) return at(cached, true);
  subtreeOwnerCache.delete(id);

  const files = listTreeFiles(TREES_ROOT);
  const nested = files.find((f) => path.basename(f) === `${id}.tree`);
  if (nested) return at(nested, false);
  for (const f of files) {
    if (!re.test(fs.readFileSync(f, "utf8"))) continue;
    subtreeOwnerCache.set(id, f);
    return at(f, true);
  }
  return null;
};

app.use((req, res: ServerResponse, next) => {
  const { pathOnly, query } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/style") { next(); return; }
  if (req.method !== "POST") { res.statusCode = 405; res.end("Method Not Allowed"); return; }
  if (!isTrustedPeer(req)) { res.statusCode = 403; res.end("Forbidden"); return; }
  if (!hasDevToken(req)) { forbid(res, "missing or bad dev token"); return; }

  const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
  const tree = sanitizeSegment(params.get("tree") ?? "");
  const styleId = (params.get("id") ?? "").trim();
  if (!tree || !styleId) { res.statusCode = 400; res.end("Missing tree or id"); return; }
  if (!STYLE_ID_RE.test(styleId)) { res.statusCode = 400; res.end("Bad style id"); return; }
  if (!toSafeRelativePath(`${tree}.tree`)) { res.statusCode = 400; res.end("Bad tree"); return; }
  const owner = ownerTreeFile(tree);
  if (!owner) { res.statusCode = 404; res.end(`No tree file owns ${tree}`); return; }

  const chunks: Buffer[] = [];
  let total = 0;
  req.on("data", (c: Buffer) => {
    total += c.length;
    if (total > 4096) { res.statusCode = 413; res.end("Payload too large"); req.destroy(); return; }
    chunks.push(c);
  });
  req.on("error", () => { if (!res.writableEnded) { res.statusCode = 500; res.end("Style error"); } });
  req.on("end", () => {
    if (res.writableEnded) return;
    // Style values are a flat "k=v" grammar; strip braces defensively.
    const value = Buffer.concat(chunks).toString("utf-8").trim().replaceAll(/[{}]/g, "");
    const before = fs.readFileSync(owner.abs, "utf8");
    const lines = before.split(/\r?\n/);
    const written = owner.viaSubtree
      ? setStyleMetaInSubtree(lines, tree, styleId, value)
      : { ...setStyleMeta(lines, styleId, value) };
    if (!written) {
      res.statusCode = 500;
      res.end(`Could not locate the body of subtree ${tree} in ${owner.rel}`);
      return;
    }
    const { action } = written;
    if (action !== "noop") {
      fs.writeFileSync(owner.abs, lines.join("\n"));
      wroteTree(owner.abs);
    }
    console.log(`[style] ${action} style:${styleId} in ${owner.rel}${owner.viaSubtree ? ` (enclosing subtree ${tree})` : ""}`);
    res.setHeader("Content-Type", "application/json");
    // The bytes it changed, as a span edit: the page shifts its spans past it, as after its own writes.
    const splice = action === "noop" ? null : smallestSplice(before, lines.join("\n"));
    const edit = splice === null ? null : { file: owner.rel, start: splice.start, oldEnd: splice.end, newEnd: splice.start + Buffer.byteLength(splice.text) };
    res.end(JSON.stringify({ ok: true, action, id: styleId, file: owner.rel, viaSubtree: owner.viaSubtree, edit }));
  });
});

// GET /__dev/open?tree=<id> — launch the editor at that tree's declaration.
//
// Why the server does this rather than the page following its own `vscode://` href:
// an <iframe sandbox> without allow-popups/allow-top-navigation cannot hand a custom
// scheme to the OS at all, and that is exactly the sandbox VS Code's Simple Browser
// frames a page in ("allow-scripts allow-forms allow-same-origin allow-downloads",
// simple-browser/dist/extension.js). Inside it the href silently does nothing. A
// same-origin fetch is unaffected, so the click routes here instead.
//
// The client sends only an address: the path and line are resolved here, from the
// same scan the source map is built with, so nothing filesystem-shaped crosses the
// wire and there is no path for a caller to traverse.
app.use((req, res: ServerResponse, next) => {
  const { pathOnly, query } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/open") { next(); return; }
  if (!isTrustedPeer(req)) { res.statusCode = 403; res.end("Forbidden"); return; }
  if (!hasDevToken(req)) { forbid(res, "missing or bad dev token"); return; }

  const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
  // `?file=trees/base-macros.tree&line=12`: a macro's definition (latex-copy's macro list), where no tree address names the place.
  if (params.has("file")) {
    const target = openablePath(PROJECT_ROOT, params.get("file") ?? "");
    const at = lineParam(params.get("line")) ?? 1;
    const fileArgv = target === null ? null : editorCommand(SOURCE_LINKS.editor, target, at);
    if (target === null || !fileArgv || fileArgv.length === 0) { res.statusCode = target === null ? 400 : 501; res.end(target === null ? "Bad file" : "No editor command configured"); return; }
    const [fileCommand, ...fileArgs] = fileArgv;
    const opened = spawn(fileCommand!, fileArgs, { detached: true, stdio: "ignore" });
    opened.on("error", (error: Error) => console.warn(`[open] ${fileCommand} failed: ${error.message}`));
    opened.unref();
    console.log(`[open] ${params.get("file")}:${at}`);
    res.statusCode = 204;
    res.end();
    return;
  }
  const tree = sanitizeSegment(params.get("tree") ?? "");
  if (!tree) { res.statusCode = 400; res.end("Missing tree"); return; }
  if (!toSafeRelativePath(`${tree}.tree`)) { res.statusCode = 400; res.end("Bad tree"); return; }
  const owner = ownerTreeFile(tree);
  if (!owner) { res.statusCode = 404; res.end(`No tree file owns ${tree}`); return; }

  // Addresses are case-folded in the map, as the compiler folds them.
  const line = locationsInSource(fs.readFileSync(owner.abs, "utf8"), owner.rel)
    .get(tree.toLowerCase())?.line ?? 1;
  const argv = editorCommand(SOURCE_LINKS.editor, owner.abs, line);
  if (!argv || argv.length === 0) { res.statusCode = 501; res.end("No editor command configured"); return; }

  // argv form, never a shell string: no interpolation can become an argument.
  const [command, ...args] = argv;
  const child = spawn(command!, args, { detached: true, stdio: "ignore" });
  child.on("error", (error: Error) => console.warn(`[open] ${command} failed: ${error.message}`));
  child.unref();
  console.log(`[open] ${owner.rel}:${line}${owner.viaSubtree ? ` (subtree ${tree})` : ""}`);
  res.statusCode = 204;
  res.end();
});

// ---------------------------------------------------------------------------
// Source spans: read and rewrite the author's text behind a rendered element.
//
// The compiler stamps every element and formula with the byte range of the
// source that produced it (`data-src="trees/0008.tree:57-63"`, see
// src/build/source-span.ts), so the page can name exactly what to change.
//
//   GET  /__dev/source?src=<span>        → { text }      the bytes as they are now
//   GET  /__dev/source?file=<path>       → { text }      the whole file as it is now
//   GET  /__dev/source?file=<path>&built=1 → { text }    the whole file as the last passing build read it
//   POST /__dev/source-edit  { src, expected, replacement }
//        → { src, edit }  the span after the write, and the edit in bytes so the
//          page can shift its other spans in the file without a rebuild
//        → 409 { reason, current } when the bytes no longer read `expected`
//
// Only `.tree` files under trees/ are reachable, resolved here (symlinks
// included) rather than trusted from the page. The write is a splice, never a
// whole-file overwrite from page state, and every one is journalled with its
// old text in build/source-edits.jsonl, since much of trees/ is uncommitted.
// Loopback-only, token-gated.
// ---------------------------------------------------------------------------

const SOURCE_EDIT_JOURNAL = path.join(PROJECT_ROOT, "build", "source-edits.jsonl");

/** The real path of a span's file when it is an editable tree file, else null. */
const resolveSpanFile = (span: SourceSpan): string | null => {
  if (!isEditableSourceFile(span.file)) return null;
  try {
    const real = fs.realpathSync(path.join(PROJECT_ROOT, span.file));
    return real.startsWith(fs.realpathSync(TREES_ROOT) + path.sep) ? real : null;
  } catch {
    return null;
  }
};

const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
};

const devGuard = (req: IncomingMessage, res: ServerResponse, method: string): boolean => {
  if (req.method !== method) { res.statusCode = 405; res.end("Method Not Allowed"); return false; }
  if (!isTrustedPeer(req)) { res.statusCode = 403; res.end("Forbidden"); return false; }
  if (!hasDevToken(req)) { forbid(res, "missing or bad dev token"); return false; }
  return true;
};

app.use((req, res: ServerResponse, next) => {
  const { pathOnly, query } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/source") { next(); return; }
  if (!devGuard(req, res, "GET")) return;
  const params = new URLSearchParams(query.replace(/^\?/, ""));
  // A whole file (`?file=`): what an edit refused as stale is placed again on. With `built=1`, the file as the
  // last passing build read it (404 when no build has passed since the server started).
  const whole = params.get("file");
  if (whole !== null) {
    const file = resolveSpanFile({ file: whole, start: 0, end: 0 });
    if (file === null) { sendJson(res, 400, { reason: "not an editable source file" }); return; }
    if (params.get("built") === "1") {
      const text = builtSources.get(file);
      if (text === undefined) sendJson(res, 404, { reason: "not built yet" });
      else sendJson(res, 200, { text });
      return;
    }
    sendJson(res, 200, { text: fs.readFileSync(file, "utf-8") });
    return;
  }
  const span = parseSourceSpan(params.get("src") ?? "");
  const file = span === null ? null : resolveSpanFile(span);
  if (span === null || file === null) { sendJson(res, 400, { reason: "not an editable source span" }); return; }
  const source = fs.readFileSync(file);
  if (span.end > source.length) { sendJson(res, 409, { reason: "out-of-range" }); return; }
  sendJson(res, 200, { text: source.subarray(span.start, span.end).toString("utf-8") });
});

/** Read a JSON request body (at most `limit` bytes) and hand it on; answers 400/413 itself. */
const readJsonBody = (req: IncomingMessage, res: ServerResponse, onBody: (body: unknown) => void, limit = 256 * 1024): void => {
  const chunks: Buffer[] = [];
  let total = 0;
  req.on("data", (c: Buffer) => {
    total += c.length;
    if (total > limit) { res.statusCode = 413; res.end("Payload too large"); req.destroy(); return; }
    chunks.push(c);
  });
  req.on("error", () => { if (!res.writableEnded) { res.statusCode = 500; res.end("Request error"); } });
  req.on("end", () => {
    if (res.writableEnded) return;
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
    } catch {
      sendJson(res, 400, { reason: "body is not JSON" });
      return;
    }
    onBody(body);
  });
};

/**
 * Replace bytes `span` of `file` (which must still read `expected`) with
 * `replacement`, atomically, and journal the old text. Every dev editor
 * writes through this.
 */
const writeSplice = (file: string, span: SourceSpan, expected: string, replacement: string): SpliceResult => {
  const result = spliceSource(fs.readFileSync(file), span, expected, replacement);
  if (!result.ok) return result;
  // Write beside the file and rename over it, so a crash mid-write cannot
  // leave a truncated tree. The temporary name does not end in .tree, so the
  // trees/ watcher ignores it.
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.source-edit`);
  fs.writeFileSync(temporary, result.source);
  fs.renameSync(temporary, file);
  wroteTree(file);
  fs.mkdirSync(path.dirname(SOURCE_EDIT_JOURNAL), { recursive: true });
  fs.appendFileSync(SOURCE_EDIT_JOURNAL, `${JSON.stringify({
    at: new Date().toISOString(), src: formatSourceSpan(span), old: expected, new: replacement,
  })}\n`);
  return result;
};

interface SourceEditRequest {
  readonly src: string;
  readonly expected: string;
  readonly replacement: string;
}

const isSourceEditRequest = (value: unknown): value is SourceEditRequest => {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record["src"] === "string"
    && typeof record["expected"] === "string"
    && typeof record["replacement"] === "string";
};

app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/source-edit") { next(); return; }
  if (!devGuard(req, res, "POST")) return;

  readJsonBody(req, res, (body) => {
    if (!isSourceEditRequest(body)) { sendJson(res, 400, { reason: "expected { src, expected, replacement }" }); return; }
    const span = parseSourceSpan(body.src);
    const file = span === null ? null : resolveSpanFile(span);
    if (span === null || file === null) { sendJson(res, 400, { reason: "not an editable source span" }); return; }
    const result = writeSplice(file, span, body.expected, body.replacement);
    if (!result.ok) { sendJson(res, 409, result); return; }
    const after = { file: span.file, start: result.edit.start, end: result.edit.newEnd };
    console.log(`[source-edit] ${body.src} → ${formatSourceSpan(after)}`);
    sendJson(res, 200, { src: formatSourceSpan(after), edit: result.edit });
  });
});

// GET /__dev/build-status — what the build badge draws when a page loads: the
// latest run's stages (null before this server's first build), whether a build
// is running, and when the last one finished (from output/ before then).
app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/build-status") { next(); return; }
  if (!isTrustedPeer(req)) { res.statusCode = 403; res.end("Forbidden"); return; }
  sendJson(res, 200, { run: currentRun, building: buildStatus === "building", lastBuildEpoch, pagesVersion, staleFiles: staleCode.files() });
});

// GET /__dev/latex-copy — a formula's or figure's source, standalone document and macros (src/build/latex-copy/).
app.use((req, res: ServerResponse, next) => {
  const { pathOnly, query } = getPathAndQuery(req.url ?? "/");
  const readSpan = (src: string): string | null => {
    const span = parseSourceSpan(src);
    const file = span === null ? null : resolveSpanFile(span);
    if (span === null || file === null) return null;
    const bytes = fs.readFileSync(file);
    return span.end > bytes.length ? null : bytes.subarray(span.start, span.end).toString("utf-8");
  };
  if (!handleLatexCopy({ root: PROJECT_ROOT, guard: devGuard, readSpan }, req, res, pathOnly, new URLSearchParams(query.replace(/^\?/, "")))) next();
});

// POST /__dev/tex-preview { src, call } → the drawing `call` makes, compiled on
// its own (src/build/tex-preview.ts): { ok: true, svg, cached, ms }, or
// { ok: false, message, log } when LaTeX fails. `src` names the span the call
// comes from, for the macro trees its file imports. Nothing is written to trees/.
app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/tex-preview") { next(); return; }
  if (!devGuard(req, res, "POST")) return;
  readJsonBody(req, res, (body) => {
    const record = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
    const span = typeof record["src"] === "string" ? parseSourceSpan(record["src"]) : null;
    const file = span === null ? null : resolveSpanFile(span);
    const call = record["call"];
    if (file === null || typeof call !== "string" || parseTexCall(call) === null) {
      sendJson(res, 400, { reason: "expected { src, call } with one LaTeX call (texfig, align, …)" });
      return;
    }
    void compileTexPreview(PROJECT_ROOT, fs.readFileSync(file, "utf8"), call).then((result) => { sendJson(res, 200, result); });
  });
});

// GET /__dev/math-macros.json — the forest's math macros as a MathLive macro
// table (src/build/editor-macros.ts), read fresh so a new \def shows up
// without a restart. Every trees/*macros.tree file, base-macros last so it wins.
app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/math-macros.json") { next(); return; }
  if (!isTrustedPeer(req)) { res.statusCode = 403; res.end("Forbidden"); return; }
  sendJson(res, 200, forestEditorMacros(TREES_ROOT));
});

// The AST view (TASK-1.2.1): the rendered tree beside the editor's syntax tree
// of its source. GET /__dev/ast/?tree=<id> is the page, /__dev/ast-view.{js,css}
// its Svelte bundle (src/dev/ast-view/, built on request), and
// GET /__dev/ast.json?tree=<id> the tree (src/build/prose/view.ts).
const TREE_ID_RE = /^[\w-]+$/;

/**
 * The tree file a request names, relative to the forest root: `file=trees/…tree`
 * (as a page's data-src spans name it), or `tree=<address>`; null when there is
 * no such file inside trees/.
 */
const requestFile = (query: string): string | null => {
  const params = new URLSearchParams(query.replace(/^\?/, ""));
  const file = params.get("file");
  if (file !== null) return resolveSpanFile({ file, start: 0, end: 0 }) === null ? null : file;
  return treeFile(params.get("tree") ?? "");
};

/** A tree address as its file, relative to the forest root; null when no file has that name. */
const treeFile = (id: string): string | null => {
  if (!TREE_ID_RE.test(id)) return null;
  for (const dir of ["trees", "trees/references"]) {
    const file = `${dir}/${id}.tree`;
    if (fs.existsSync(path.join(PROJECT_ROOT, file))) return file;
  }
  return null;
};

/**
 * Move a node through the AST editor and write it; answers with the new view
 * (200), or why not: 409 when the file changed since the view was built, 422
 * when the schema forbids the move.
 */
/** Write a planned splice to `file`; the status and payload to answer with (the fresh view on success). */
const writePlan = async (file: string, plan: MovePlan, what: string): Promise<[number, Record<string, unknown>]> => {
  if (plan.kind === "stale") return [409, { stale: true, reason: "the file changed since this view was loaded", view: await loadView(PROJECT_ROOT, file) }];
  if (plan.kind === "refused") return [422, { reason: plan.reason }];
  if (plan.kind === "write") {
    const written = writeSplice(path.join(PROJECT_ROOT, file), { file, start: plan.start, end: plan.end }, plan.expected, plan.replacement);
    if (!written.ok) return [409, { reason: `write refused: ${written.reason}` }];
    console.log(`[ast] ${file} ${what}`);
    // The bytes it changed, so the page can shift its spans past them and go on editing before the rebuild.
    const edit = { file, start: plan.start, oldEnd: plan.end, newEnd: plan.start + Buffer.byteLength(plan.replacement) };
    return [200, { view: await loadView(PROJECT_ROOT, file), written: true, edit }];
  }
  return [200, { view: await loadView(PROJECT_ROOT, file), written: false }];
};

/** What a move would write, without writing it: the file now and after, for a page's diff preview. */
const previewMove = async (file: string, request: MoveRequest): Promise<[number, unknown]> => {
  const { plan } = await planMove(PROJECT_ROOT, file, request);
  if (plan.kind === "stale") return [409, { stale: true, reason: "the file changed since this view was loaded" }];
  if (plan.kind === "refused") return [422, { reason: plan.reason }];
  const bytes = fs.readFileSync(path.join(PROJECT_ROOT, file));
  const before = bytes.toString("utf8");
  const after = plan.kind === "write"
    ? Buffer.concat([bytes.subarray(0, plan.start), Buffer.from(plan.replacement, "utf8"), bytes.subarray(plan.end)]).toString("utf8")
    : before;
  return [200, { before, after }];
};

const moveAndReload = async (file: string, request: MoveRequest & { readonly dryRun?: unknown }): Promise<[number, unknown]> => {
  try {
    if (request.dryRun === true) return await previewMove(file, request);
    const { plan, moved } = await planMove(PROJECT_ROOT, file, request);
    const [status, payload] = await writePlan(file, plan, `move ${request.id} → ${request.targetId}[${request.index}]`);
    // Where the node went, so a page can pick it up again after the reload.
    const view = payload["view"] as ViewFile | undefined;
    const movedId = status === 200 && moved !== null && view !== undefined ? nodeWithin(view, moved)?.id ?? null : null;
    return [status, status === 200 ? { ...payload, movedId } : payload];
  } catch (error) {
    return [500, reasonOf(error)];
  }
};

/**
 * A new tree from `input` (`thm: Title`), transcluded after node `request.id` of
 * `file`: the file is written first, then the transclusion; when that is refused the
 * new file is taken back, so a failed request leaves the forest as it was.
 */
const newTreeAndReload = async (file: string, request: Omit<InsertRequest, "name" | "arg">, input: string): Promise<[number, unknown]> => {
  try {
    const tree = await planNewTree(PROJECT_ROOT, input, new Date());
    await writeNewTree(PROJECT_ROOT, tree);
    const { plan } = await planInsert(PROJECT_ROOT, file, { ...request, name: "transclude", arg: tree.address });
    const [status, payload] = await writePlan(file, plan, `new tree ${tree.address}, transcluded from ${request.id}`);
    if (status !== 200) { await removeNewTree(PROJECT_ROOT, tree); return [status, payload]; }
    console.log(`[ast] new tree ${tree.file}`);
    return [200, { ...payload, address: tree.address, file: tree.file }];
  } catch (error) {
    return [500, reasonOf(error)];
  }
};

const typeAndReload = async (file: string, request: TypingRequest): Promise<[number, unknown]> => {
  try {
    const { plan, focus } = await planTyping(PROJECT_ROOT, file, request);
    const [status, payload] = await writePlan(file, plan, `${request.op} ${request.id}`);
    return [status, status === 200 ? { ...payload, focus } : payload];
  } catch (error) {
    return [500, reasonOf(error)];
  }
};

const insertAndReload = async (file: string, request: InsertRequest): Promise<[number, unknown]> => {
  try {
    const { plan, focus } = await planInsert(PROJECT_ROOT, file, request);
    const [status, payload] = await writePlan(file, plan, `insert \\${request.name} from ${request.id}`);
    return [status, status === 200 ? { ...payload, focus } : payload];
  } catch (error) {
    return [500, reasonOf(error)];
  }
};

/** Delete a node; the answer carries the splice that undoes it, against the file now written. */
const removeAndReload = async (file: string, request: { readonly digest: string; readonly id: string }): Promise<[number, unknown]> => {
  try {
    const { plan, undo } = await planRemove(PROJECT_ROOT, file, request);
    const [status, payload] = await writePlan(file, plan, `remove ${request.id}`);
    const view = payload["view"] as ViewFile | undefined;
    return [status, status === 200 && view !== undefined && undo !== null ? { ...payload, undo: { ...undo, digest: view.digest } } : payload];
  } catch (error) {
    return [500, reasonOf(error)];
  }
};

const fieldAndReload = async (file: string, request: FieldRequest): Promise<[number, unknown]> => {
  try {
    return await writePlan(file, await planField(PROJECT_ROOT, file, request), `set ${request.field} of ${request.id}`);
  } catch (error) {
    return [500, reasonOf(error)];
  }
};

const entryAndReload = async (file: string, request: EntryRequest): Promise<[number, unknown]> => {
  try {
    const what = request.entry === undefined ? `add \\${request.command ?? "?"} to ${request.id}` : `set entry ${request.entry}`;
    return await writePlan(file, await planEntry(PROJECT_ROOT, file, request), what);
  } catch (error) {
    return [500, reasonOf(error)];
  }
};

const argsAndReload = async (file: string, request: ArgsRequest): Promise<[number, unknown]> => {
  try {
    return await writePlan(file, await planMacroArgs(PROJECT_ROOT, file, request), `set the arguments of ${request.id}`);
  } catch (error) {
    return [500, reasonOf(error)];
  }
};

const spliceAndReload = async (file: string, request: SpliceRequest): Promise<[number, unknown]> => {
  try {
    return await writePlan(file, await planSplice(PROJECT_ROOT, file, request), `splice ${request.start}-${request.end}`);
  } catch (error) {
    return [500, reasonOf(error)];
  }
};


/** The page of one of the dev server's Svelte views (/__dev/ast/, /__dev/split/): its shell and its bundle at /__dev/<name>.{js,css}. */
const viewShell = (name: ViewName, title: string, root: string): string => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="icon" type="image/svg+xml" href="/${SITE}/notes-icon.svg">
  ${toHtml(themeBootstrap())}
  <link rel="stylesheet" href="/${SITE}/style.css">
  <link rel="stylesheet" href="/__dev/${name}.css">
  <script>window.__devToken = ${JSON.stringify(DEV_TOKEN)}; window.__devSite = ${JSON.stringify(SITE)};</script>
</head>
<body>
  <div id="${root}"></div>
  <script type="module" src="/__dev/${name}.js"></script>
</body>
</html>
`;

const reasonOf = (error: unknown): { reason: string } => ({ reason: error instanceof Error ? error.message : String(error) });

type AstRoute = (req: IncomingMessage, res: ServerResponse, file: string) => void;

/** The JSON routes over a tree file's AST: method, and what to do with a request that passed the guard. */
/** The Forester language server, for the page editor's completion and hover (TASK-26.3); started on first use. */
const devLsp = new DevLanguageServer(PROJECT_ROOT);

/** `{ offset, insert? }` with a byte offset and optional unsaved typed text. */
const lspQuery = (body: unknown): { offset: number; insert: string } | null => {
  const { offset, insert } = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
  if (typeof offset !== "number" || (insert !== undefined && typeof insert !== "string")) return null;
  return { offset, insert: insert ?? "" };
};

const AST_ROUTES: ReadonlyMap<string, readonly [string, AstRoute]> = new Map<string, readonly [string, AstRoute]>([
  ["/__dev/ast.json", ["GET", (_req, res, file) => {
    loadView(PROJECT_ROOT, file).then((view) => sendJson(res, 200, view)).catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
  }]],
  ["/__dev/ast-targets", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isTargetsRequest(body)) { sendJson(res, 400, { reason: "expected { digest, id }" }); return; }
    legalTargets(PROJECT_ROOT, file, body.digest, body.id)
      .then((targets) => (targets === "stale"
        ? sendJson(res, 409, { reason: "the file changed since this page was built" })
        : sendJson(res, 200, { targets })))
      .catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
  })]],
  ["/__dev/ast-insertions", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isTargetsRequest(body)) { sendJson(res, 400, { reason: "expected { digest, id }" }); return; }
    legalInsertions(PROJECT_ROOT, file, body.digest, body.id, (body as { sides?: unknown }).sides === "all")
      .then((insertions) => (insertions === "stale"
        ? sendJson(res, 409, { reason: "the file changed since this page was built" })
        : sendJson(res, 200, { insertions })))
      .catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
  })]],
  ["/__dev/ast-insert", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isInsertRequest(body)) { sendJson(res, 400, { reason: "expected { digest, id, name }" }); return; }
    void insertAndReload(file, body).then(([status, payload]) => sendJson(res, status, payload));
  })]],
  // A new tree transcluded after a block: { digest, id, input, side? } → { address, file, view }.
  ["/__dev/new-tree", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    const input = typeof body === "object" && body !== null ? (body as Record<string, unknown>)["input"] : undefined;
    if (typeof input !== "string" || !isInsertRequest({ ...(body as object), name: "transclude" })) { sendJson(res, 400, { reason: "expected { digest, id, input, side? }" }); return; }
    const { digest, id, side } = body as InsertRequest;
    void newTreeAndReload(file, side === undefined ? { digest, id } : { digest, id, side }, input).then(([status, payload]) => sendJson(res, status, payload));
  })]],
  // A typing rewrite (Enter, Backspace, Tab): { digest, op: split|merge|indent|outdent|merge-columns, id, at? } → { focus, view }.
  ["/__dev/ast-typing", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isTypingRequest(body)) { sendJson(res, 400, { reason: "expected { digest, op, id, at? } (at, a byte offset, for a split only)" }); return; }
    void typeAndReload(file, body).then(([status, payload]) => sendJson(res, status, payload));
  })]],
  ["/__dev/ast-move", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isMoveRequest(body)) { sendJson(res, 400, { reason: "expected { digest, id, targetId, index }" }); return; }
    void moveAndReload(file, body).then(([status, payload]) => sendJson(res, status, payload));
  })]],
  ["/__dev/ast-remove", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isTargetsRequest(body)) { sendJson(res, 400, { reason: "expected { digest, id }" }); return; }
    void removeAndReload(file, body).then(([status, payload]) => sendJson(res, status, payload));
  })]],
  // A section's title and taxon as written: { id } → { digest, fields, file } (the file, for a tree named by address).
  ["/__dev/frontmatter", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    const { id, digest } = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
    if (typeof id !== "string" || (digest !== undefined && typeof digest !== "string")) { sendJson(res, 400, { reason: "expected { id, digest? }" }); return; }
    readFrontmatter(PROJECT_ROOT, file, id, digest)
      .then((found) => {
        if (found === "stale") sendJson(res, 409, { reason: "the file changed since this page was built" });
        else if (found === null) sendJson(res, 422, { reason: `${id} is not a section with frontmatter` });
        else sendJson(res, 200, { ...found, file });
      })
      .catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
  })]],
  ["/__dev/frontmatter-set", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isFieldRequest(body)) { sendJson(res, 400, { reason: "expected { digest, id, field: title|taxon, value }" }); return; }
    void fieldAndReload(file, body).then(([status, payload]) => sendJson(res, status, payload));
  })]],
  // A section's other frontmatter: { digest, id, entry, value } sets (empty removes), { digest, id, command, key?, value } adds.
  ["/__dev/frontmatter-entry", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isEntryRequest(body)) { sendJson(res, 400, { reason: "expected { digest, id, entry, value } or { digest, id, command, key?, value }" }); return; }
    void entryAndReload(file, body).then(([status, payload]) => sendJson(res, status, payload));
  })]],
  // A macro call's arguments, for its form: { digest, id } → { digest, name, params, values } (TASK-1.24).
  ["/__dev/macro-args", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isTargetsRequest(body)) { sendJson(res, 400, { reason: "expected { digest, id }" }); return; }
    readMacroArgs(PROJECT_ROOT, file, body.id, body.digest)
      .then((found) => {
        if ("reason" in found) sendJson(res, found.stale === true ? 409 : 422, { reason: found.reason });
        else sendJson(res, 200, found);
      })
      .catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
  })]],
  // Write a macro call's arguments: { digest, id, values } → { view }, each argument checked against its signature.
  ["/__dev/macro-args-set", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isArgsRequest(body)) { sendJson(res, 400, { reason: "expected { digest, id, values }" }); return; }
    void argsAndReload(file, body).then(([status, payload]) => sendJson(res, status, payload));
  })]],
  // What the language server offers at a byte offset of the file, after typing `insert` there:
  // { offset, insert? } → { entries } (@forester/core CompletionEntry), the same items as VS Code's.
  ["/__dev/lsp-completion", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    const q = lspQuery(body);
    if (q === null) { sendJson(res, 400, { reason: "expected { offset, insert? }" }); return; }
    devLsp.completion(path.join(PROJECT_ROOT, file), q.offset, q.insert)
      .then((entries) => (entries === null ? sendJson(res, 400, { reason: "offset is not a character boundary of the file" }) : sendJson(res, 200, { entries })))
      .catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
  })]],
  // The hover at a byte offset: { offset } → { markdown } ("" when there is none).
  ["/__dev/lsp-hover", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    const q = lspQuery(body);
    if (q === null) { sendJson(res, 400, { reason: "expected { offset }" }); return; }
    devLsp.hover(path.join(PROJECT_ROOT, file), q.offset)
      .then((markdown) => (markdown === null ? sendJson(res, 400, { reason: "offset is not a character boundary of the file" }) : sendJson(res, 200, { markdown })))
      .catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
  })]],
  ["/__dev/ast-splice", ["POST", (req, res, file) => readJsonBody(req, res, (body) => {
    if (!isSpliceRequest(body)) { sendJson(res, 400, { reason: "expected { digest, start, end, expected, replacement }" }); return; }
    void spliceAndReload(file, body).then(([status, payload]) => sendJson(res, status, payload));
  })]],
]);

app.use((req, res: ServerResponse, next) => {
  const { pathOnly, query } = getPathAndQuery(req.url ?? "/");
  const route = AST_ROUTES.get(pathOnly);
  if (route === undefined) { next(); return; }
  const [method, handle] = route;
  if (!devGuard(req, res, method)) return;
  const file = requestFile(query);
  if (file === null) { sendJson(res, 404, { reason: "no tree file with that address" }); return; }
  handle(req, res, file);
});

// GET /__dev/taxa — the taxa a section may take, most used first (src/build/taxa.ts).
app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/taxa") { next(); return; }
  if (!devGuard(req, res, "GET")) return;
  forestTaxa(PROJECT_ROOT).then((taxa) => sendJson(res, 200, { taxa })).catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
});

// GET /__dev/next-address?prefix=P — the address `forester new --prefix P` would allocate,
// from @forester/core's port of the compiler's allocator (src/build/addresses.ts).
app.use((req, res: ServerResponse, next) => {
  const { pathOnly, query } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/next-address") { next(); return; }
  if (!devGuard(req, res, "GET")) return;
  const prefix = new URLSearchParams(query.replace(/^\?/, "")).get("prefix");
  if (prefix !== null && !/^[\w-]{0,64}$/.test(prefix)) { sendJson(res, 400, { reason: "a prefix is letters, digits, _ and -" }); return; }
  forestClaims(PROJECT_ROOT).then((claims) => sendJson(res, 200, { address: nextAddress(claims, { prefix }) })).catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
});

/**
 * Addresses renamed since this server started, old to new. A rebuild removes the
 * old page (the output holds only pages forester produces), so a page still open
 * at the old address, or a stale link to it, goes to the new one instead of a 404.
 */
const renamedPages = new Map<string, string>();

app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  const page = pathOnly.startsWith(`/${SITE}/`) ? /^([^/]+)\/(?:index\.html)?$/.exec(pathOnly.slice(SITE.length + 2))?.[1] : undefined;
  // A malformed escape is no renamed page: it goes on to the next route, which answers 404, not 500.
  const from = page === undefined ? undefined : decodedOrNull(page) ?? undefined;
  const moved = from === undefined ? undefined : renamedPages.get(from);
  if (from === undefined || moved === undefined || fs.existsSync(path.join(ROOT, SITE, from, "index.html"))) { next(); return; }
  res.writeHead(302, { Location: `/${SITE}/${encodeURIComponent(moved)}/` });
  res.end();
});

// POST /__dev/rename-tree { from, to } — rename a tree's address and every reference
// to it (@forester/core renamePlan, src/build/rename.ts); the watcher rebuilds.
app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/rename-tree") { next(); return; }
  if (!devGuard(req, res, "POST")) return;
  readJsonBody(req, res, (body) => {
    const { from, to } = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
    if (typeof from !== "string" || typeof to !== "string") { sendJson(res, 400, { reason: "expected { from, to }" }); return; }
    renameInForest(PROJECT_ROOT, from, to)
      .then((out) => (out.ok
        ? (renamedPages.set(from, to), sendJson(res, 200, { move: out.plan.move, edits: out.plan.edits.length, files: out.files }))
        : sendJson(res, 422, { reason: out.reason })))
      .catch((error: unknown) => sendJson(res, 500, reasonOf(error)));
  });
});

// POST /__dev/replays — a recording from the dev panel's recorder (src/dev/page-debug.ts), saved as a new file in
// .scratch/replays/ (gitignored) so it outlives the clipboard; answers { path } relative to the project.
const saveReplay = recordingsHandler({ dir: path.join(PROJECT_ROOT, ".scratch", "replays"), relativeTo: PROJECT_ROOT });
app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/replays") { next(); return; }
  if (!devGuard(req, res, "POST")) return;
  void saveReplay(req, res);
});

// The Svelte views' pages and their bundles: the AST view, and the split view (document beside board or graph).
const VIEW_PAGES: readonly { readonly name: ViewName; readonly path: string; readonly title: string; readonly root: string }[] = [
  { name: "ast-view", path: "/__dev/ast", title: "AST view", root: "ast-root" },
  { name: "split-view", path: "/__dev/split", title: "Split view", root: "split-root" },
];

app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  const page = VIEW_PAGES.find((p) => pathOnly === `${p.path}/` || pathOnly === p.path);
  const assetOf = VIEW_PAGES.find((p) => pathOnly === `/__dev/${p.name}.js` || pathOnly === `/__dev/${p.name}.css`);
  if (page === undefined && assetOf === undefined) { next(); return; }
  if (!isTrustedPeer(req)) { res.statusCode = 404; res.end("Not found"); return; }
  if (page !== undefined) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(viewShell(page.name, page.title, page.root));
    return;
  }
  const asset = pathOnly.endsWith(".js") ? "js" : "css";
  viewBundle(assetOf!.name)
    .then((bundle) => {
      res.setHeader("Content-Type", asset === "js" ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8");
      res.end(bundle[asset]);
    })
    .catch((error: unknown) => {
      res.statusCode = 500;
      res.end(`/* ${assetOf!.title} bundle failed: ${reasonOf(error).reason} */`);
    });
});

// Serve the dev-only browser modules (localhost; never part of published output).
// Each is authored in strict TS under src/dev/ and type-stripped on the fly by
// esbuild so the browser gets plain JS. The name is matched against an allowlist
// rather than joined into a path, so this route can never read outside the set.
const DEV_MODULES: ReadonlySet<string> = new Set(["style-ui", "theme-ui", "source-edit", "build-status", "live-update", "page-debug"]);
const DEV_MODULE_RE = /^\/__dev\/([a-z\d-]+)\.js$/;

// Every module is bundled, not only type-stripped: they share code
// (src/dev/icons.ts, MathLive, src/build/source-span.ts), and a
// stripped module that imports anything fails in the browser as a classic
// script ("Cannot use import statement outside a module").
const compileDevModule = async (modulePath: string): Promise<string> => {
  const result = await esbuild.build({
    entryPoints: [modulePath], bundle: true, write: false, format: "iife", target: "es2020", logLevel: "silent",
    // A stylesheet a module imports (page-debug.ts, the perf HUD's) arrives as its text, for the module to add.
    loader: { ".css": "text" },
  });
  return result.outputFiles[0]?.text ?? "";
};

app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  const name = DEV_MODULE_RE.exec(pathOnly)?.[1];
  if (name === undefined || !DEV_MODULES.has(name)) { next(); return; }
  const modulePath = path.join(PROJECT_ROOT, "src", "dev", `${name}.ts`);
  if (!isTrustedPeer(req) || !fs.existsSync(modulePath)) {
    res.statusCode = 404; res.end("Not found"); return;
  }
  compileDevModule(modulePath)
    .then((code) => {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      res.end(code);
    })
    .catch((error: unknown) => {
      res.statusCode = 500;
      res.end(`// ${name} transform error: ${error instanceof Error ? error.message : String(error)}`);
    });
});

// /__dev/symbol-arena/ — each snippet drawn as LaTeX, KaTeX and in the rule
// editor, side by side (src/symbol-arena/, generated by `just symbol-arena`).
const arenaOptions = { root: PROJECT_ROOT, trusted: isTrustedPeer, compile: compileDevModule };
app.use((req, res: ServerResponse, next) => {
  // A rejection here was unhandled, and Node exits on one: answer 500 instead.
  handleArena(arenaOptions, req, res).then((handled) => { if (!handled) next(); }, (error: unknown) => {
    console.error("[symbol-arena]", error);
    if (res.headersSent) {res.destroy();} else { res.statusCode = 500; res.end("Arena error"); }
  });
});

app.use(serveStatic(ROOT));

const server = app.listen(PORT, BIND_HOST, () => {
  console.log(`Server running at http://${BIND_HOST}:${PORT}/${SITE}/`);
  if (LAN_HOST !== undefined && LAN_TOKEN !== null) console.log(`LAN: open http://${LAN_HOST}:${PORT}/${SITE}/?lan=${LAN_TOKEN} once on the device`);
  console.log(`Serving files from: ${ROOT}`);
  if (!RAW_SITE_SEGMENT) {
    console.warn(
      "[warn] forest.toml `url` has no path segment; serving under /notes/. " +
        "Set a path (e.g. https://<you>.github.io/<repo>/) so local links match the deployed site.",
    );
  }
  if (!SERVE_ONLY) console.log(`Watching sources: ${TREES_ROOT}`);
});

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

const shutdown = (): void => {
  console.log("\n[server] shutting down...");
  // Build runs in-process now; let any in-flight stage finish naturally.
  wss.close();
  devLsp.stop();
  server.close(() => process.exit(0));
  // Force exit if server doesn't close within 3s
  setTimeout(() => process.exit(1), 3000).unref();
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGTSTP", shutdown);
