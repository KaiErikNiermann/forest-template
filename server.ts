import connect from "connect";
import * as esbuild from "esbuild";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import chokidar from "chokidar";
import serveStatic from "serve-static";
import { WebSocket, WebSocketServer } from "ws";
import { frontmatterInsertIndex, setStyleMeta, setStyleMetaInSubtree } from "./scripts/build/frontmatter";
import { locationsInSource } from "./scripts/build/source-links/locate";
import { SOURCE_LINKS, editorCommand } from "./scripts/build/source-links/config";
import {
  DEV_TOKEN_HEADER, STYLE_ID_RE, isAllowedHost, isAllowedOrigin, isValidToken, newDevToken,
} from "./scripts/dev-guard";

const PORT = 1313;
const WS_PORT = 35_729;
const BIND_HOST = process.env.BIND_HOST ?? "127.0.0.1";
const WS_HOST = "127.0.0.1";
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

const broadcastBuildStart = (): void => {
  buildStatus = "building";
  console.log("[build] started");
  broadcast(JSON.stringify({ type: "build_start" }));
};

const broadcastBuildDone = (): void => {
  buildStatus = "idle";
  lastBuildEpoch = Date.now();
  console.log(`[build] done at ${formatTimestamp()}`);
  broadcast(JSON.stringify({ type: "build_done", epoch: lastBuildEpoch }));
  broadcast(JSON.stringify({ type: "reload" }));
};

// Each build runs in a FRESH subprocess (tsx scripts/build.ts) rather than
// in-process. The on-disk cache still makes it incremental, but a new process
// always loads the current renderer/stage code — so editing build/renderer
// source can never leave this long-running server rendering with a stale
// in-memory module (which would poison the content-hash cache).
const TSX_BIN = path.join(PROJECT_ROOT, "node_modules", ".bin", "tsx");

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

const runBuild = (only: StageFilter = null): void => {
  if (buildInFlight) {
    queuedFilter = buildQueued ? mergeFilters(queuedFilter, only) : only;
    buildQueued = true;
    return;
  }
  buildInFlight = true;
  broadcastBuildStart();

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
  const args =
    only === null
      ? ["scripts/build.ts", "--skip-manual"]
      : ["scripts/build.ts", "--skip-manual", "--only", only.join(",")];
  if (only !== null) console.log(`[build] scoped rebuild: ${only.join(", ")}`);
  const child = spawn(TSX_BIN, args, {
    cwd: PROJECT_ROOT,
    stdio: ["ignore", "inherit", "inherit"], // stream the build's own logs to our console
  });
  child.on("error", (err) => {
    console.error(`[build] failed to spawn: ${err.message}`);
    finish();
  });
  child.on("exit", (code) => {
    if (code !== 0) console.error(`[build] subprocess exited with code ${code}`);
    finish();
  });
};

// ---------------------------------------------------------------------------
// Client-side dev script
// ---------------------------------------------------------------------------

// Per-session secret for the state-changing /__dev/* routes: embedded in the
// injected script below, sent back in a custom header (see scripts/dev-guard.ts).
const DEV_TOKEN = newDevToken();

// String.raw is REQUIRED here: the emitted browser script contains `<\/script>` and
// regex literals like /\/notes\//, whose backslashes must survive verbatim.
const DEV_SCRIPT = String.raw`<script>
(function() {
  if (!(location.hostname === "localhost" || location.hostname === "127.0.0.1")) return;

  var STORAGE_KEY = "forester_build_status";
  var saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch(_) {}

  var el = document.createElement("div");
  el.id = "build-indicator";
  // Painted from the site's own theme tokens, like the two dev toolbars: the
  // old fixed dark wash (black at 20% with white text) was legible on the dark
  // theme only, and turned into white-on-pale-grey the moment you switched.
  // Only the state colours stay literal — amber and green read on both grounds.
  el.style.cssText = "position:fixed;bottom:12px;right:12px;z-index:99999;padding:6px 12px;"
    + "border-radius:6px;font:12px/1.4 system-ui,sans-serif;pointer-events:none;"
    + "transition:opacity .3s,background .3s;display:flex;align-items:center;gap:6px;"
    + "background:var(--bg-color,#fff);backdrop-filter:blur(4px);";

  var dot = document.createElement("span");
  dot.style.cssText = "width:8px;height:8px;border-radius:50%;display:inline-block;flex-shrink:0;";
  var label = document.createElement("span");

  el.appendChild(dot);
  el.appendChild(label);
  document.body.appendChild(el);

  var style = document.createElement("style");
  style.textContent = "@keyframes build-pulse{0%,100%{opacity:.4}50%{opacity:1}}";
  document.head.appendChild(style);

  var buildTime = null;
  var tickTimer = null;

  function fmtElapsed(ms) {
    var s = Math.floor(ms / 1000);
    if (s < 60) return s + "s";
    var m = Math.floor(s / 60); s = s % 60;
    if (m < 60) return m + "m " + (s < 10 ? "0" : "") + s + "s";
    var h = Math.floor(m / 60); m = m % 60;
    return h + "h " + (m < 10 ? "0" : "") + m + "m";
  }

  function renderBuilt() {
    if (!buildTime) return;
    var ago = fmtElapsed(Date.now() - buildTime);
    label.innerHTML = "<span style='color:var(--muted-color,#6b7280)'>" + ago + " ago</span>"
      + " <span style='color:#16a34a'>Built</span>";
  }

  function showBuilding() {
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    el.style.border = "1px solid rgba(202,138,4,0.55)";
    dot.style.background = "#ca8a04";
    dot.style.animation = "build-pulse 1s ease-in-out infinite";
    label.innerHTML = "<span style='color:#ca8a04'>Building\u2026</span>";
  }

  function showBuilt(epoch) {
    buildTime = epoch;
    el.style.border = "1px solid rgba(22,163,74,0.45)";
    dot.style.background = "#16a34a";
    dot.style.animation = "none";
    renderBuilt();
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(renderBuilt, 1000);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ epoch: epoch })); } catch(_) {}
  }

  if (saved && saved.epoch) showBuilt(saved.epoch);
  else {
    el.style.border = "1px solid rgba(22,163,74,0.45)";
    dot.style.background = "#16a34a";
    dot.style.animation = "none";
    label.innerHTML = "<span style='color:var(--muted-color,#6b7280)'>--</span>"
      + " <span style='color:#16a34a'>Built</span>";
  }

  var wsUrl = "ws://${WS_HOST}:${WS_PORT}";

  // Reloading mid-edit is how the styling UI loses work: writing a style kicks
  // off the very build whose reload would then cancel the drag in progress and
  // discard anything not yet committed. So ask the UI whether it's mid-flight
  // and hold the reload until it goes quiet (capped, so a wedged flag can't
  // pin the page on stale output forever).
  var RELOAD_POLL = 400;
  var RELOAD_MAX_WAIT = 60000;
  var reloadPending = false;

  // NB: named to not collide with the styleUi script element below — one scope.
  function getStyleUi() {
    var ui = window.__styleUi;
    return ui && typeof ui.busy === "function" ? ui : null;
  }

  // Reloading is the point of this socket, so every failure path here must end
  // in a reload: the caller's catch swallows throws, which would otherwise turn
  // any bug in the gate into a silently dead hot reload.
  function requestReload() {
    try {
      var ui = getStyleUi();
      if (!ui || !ui.busy()) { location.reload(); return; }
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
        location.reload();
      }, RELOAD_POLL);
    } catch(_) {
      location.reload();
    }
  }

  function wsConnect() {
    var ws = new WebSocket(wsUrl);
    ws.onmessage = function(e) {
      try {
        var msg = JSON.parse(e.data);
        if (msg.type === "build_start") { showBuilding(); return; }
        if (msg.type === "build_done") { showBuilt(msg.epoch); return; }
        if (msg.type === "reload") { requestReload(); return; }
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
  ["style-ui", "theme-ui"].forEach(function(name) {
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
  if (!isAllowedHost(req.headers.host, PORT)) { forbid(res, "bad Host"); return; }
  if ((req.url ?? "/").startsWith("/__dev/") && !isAllowedOrigin(req.headers.origin, PORT)) { forbid(res, "bad Origin"); return; }
  next();
});
// The socket only pushes build status, but a foreign page could still watch it,
// so it gets the same Host / Origin checks as the HTTP side.
const wss = new WebSocketServer({
  host: BIND_HOST,
  port: WS_PORT,
  verifyClient: (info: { origin: string; req: IncomingMessage }) => isAllowedHost(info.req.headers.host, WS_PORT) && isAllowedOrigin(info.origin || undefined, PORT),
});

console.log(`Live reload WebSocket server on port ${WS_PORT}`);

wss.on("connection", (ws) => {
  if (buildStatus === "building") {
    ws.send(JSON.stringify({ type: "build_start" }));
  } else if (lastBuildEpoch) {
    ws.send(JSON.stringify({ type: "build_done", epoch: lastBuildEpoch }));
  }
});

// ---------------------------------------------------------------------------
// File watchers
// ---------------------------------------------------------------------------

if (SERVE_ONLY) {
  // Docker / serve-only mode: just watch output and debounce into a single reload
  console.log("[mode] serve-only (SERVE_ONLY=1)");

  const outputWatcher = chokidar.watch(ROOT, {
    ignored: /(^|[/\\])\../,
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
    ignored: /(^|[/\\])\../,
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 },
  });

  const onSourceChange = (): void => {
    // Debounce rapid saves (e.g. multiple tree files changed at once)
    if (sourceDebounceTimer) clearTimeout(sourceDebounceTimer);
    sourceDebounceTimer = setTimeout(() => {
      sourceDebounceTimer = null;
      runBuild();
    }, 300);
  };

  sourceWatcher.on("change", onSourceChange);
  sourceWatcher.on("add", onSourceChange);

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

const injectDevScript = (html: string): string => {
  if (html.includes("</body>")) return html.replace("</body>", `${DEV_SCRIPT}</body>`);
  if (html.includes("</head>")) return html.replace("</head>", `${DEV_SCRIPT}</head>`);
  return `${html}${DEV_SCRIPT}`;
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

// State-changing / launching routes also need the per-session token.
const hasDevToken = (req: { headers: Record<string, string | string[] | undefined> }): boolean => {
  const value = req.headers[DEV_TOKEN_HEADER];
  return isValidToken(typeof value === "string" ? value : undefined, DEV_TOKEN);
};

// Frontmatter-only insertion: forester treats a \meta inside rendered content as a
// hard error, so injected lines must land in the leading frontmatter run. The
// region scan is brace-aware — see scripts/build/frontmatter.ts.

app.use((req, res: ServerResponse, next) => {
  const { pathOnly, query } = getPathAndQuery(req.url ?? "/");
  if (pathOnly !== "/__dev/attach") { next(); return; }
  if (req.method !== "POST") { res.statusCode = 405; res.end("Method Not Allowed"); return; }
  if (!isLoopback(req.socket.remoteAddress ?? undefined)) { res.statusCode = 403; res.end("Forbidden"); return; }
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
// would strand the value in content (see scripts/build/frontmatter.ts).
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
  if (!isLoopback(req.socket.remoteAddress ?? undefined)) { res.statusCode = 403; res.end("Forbidden"); return; }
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
    const lines = fs.readFileSync(owner.abs, "utf8").split(/\r?\n/);
    const written = owner.viaSubtree
      ? setStyleMetaInSubtree(lines, tree, styleId, value)
      : { ...setStyleMeta(lines, styleId, value) };
    if (!written) {
      res.statusCode = 500;
      res.end(`Could not locate the body of subtree ${tree} in ${owner.rel}`);
      return;
    }
    const { action } = written;
    if (action !== "noop") fs.writeFileSync(owner.abs, lines.join("\n"));
    console.log(`[style] ${action} style:${styleId} in ${owner.rel}${owner.viaSubtree ? ` (enclosing subtree ${tree})` : ""}`);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, action, id: styleId, file: owner.rel, viaSubtree: owner.viaSubtree }));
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
  if (!isLoopback(req.socket.remoteAddress ?? undefined)) { res.statusCode = 403; res.end("Forbidden"); return; }
  if (!hasDevToken(req)) { forbid(res, "missing or bad dev token"); return; }

  const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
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

// Serve the dev-only browser modules (localhost; never part of published output).
// Each is authored in strict TS under scripts/dev/ and type-stripped on the fly by
// esbuild so the browser gets plain JS. The name is matched against an allowlist
// rather than joined into a path, so this route can never read outside the set.
const DEV_MODULES: ReadonlySet<string> = new Set(["style-ui", "theme-ui"]);
const DEV_MODULE_RE = /^\/__dev\/([a-z\d-]+)\.js$/;
app.use((req, res: ServerResponse, next) => {
  const { pathOnly } = getPathAndQuery(req.url ?? "/");
  const name = DEV_MODULE_RE.exec(pathOnly)?.[1];
  if (name === undefined || !DEV_MODULES.has(name)) { next(); return; }
  const modulePath = path.join(PROJECT_ROOT, "scripts", "dev", `${name}.ts`);
  if (!isLoopback(req.socket.remoteAddress ?? undefined) || !fs.existsSync(modulePath)) {
    res.statusCode = 404; res.end("Not found"); return;
  }
  esbuild.transform(fs.readFileSync(modulePath, "utf8"), { loader: "ts", target: "es2019" })
    .then(({ code }) => {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      res.end(code);
    })
    .catch((error: unknown) => {
      res.statusCode = 500;
      res.end(`// ${name} transform error: ${error instanceof Error ? error.message : String(error)}`);
    });
});

app.use(serveStatic(ROOT));

const server = app.listen(PORT, BIND_HOST, () => {
  console.log(`Server running at http://${BIND_HOST}:${PORT}/${SITE}/`);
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
  server.close(() => process.exit(0));
  // Force exit if server doesn't close within 3s
  setTimeout(() => process.exit(1), 3000).unref();
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGTSTP", shutdown);
