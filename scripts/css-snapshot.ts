/*
 * css-snapshot — full-page screenshots of the published site, for proving that a
 * CSS refactor changed nothing visible.
 *
 * Captures a fixed page set (one page per feature family) across both themes and
 * the theme's three layout bands, then compares two runs by hashing the PNGs.
 * Byte-equality is the whole point: a phase that is supposed to be a no-op has to
 * produce identical pixels, and anything else is a finding to look at.
 *
 * It drives the same hand-rolled CDP client the math-layout check uses
 * (scripts/build/math-layout/chrome.ts) rather than adding Playwright — see the
 * header of scripts/build/stages/math-layout.ts for why that choice was made.
 *
 *     pnpm exec tsx scripts/css-snapshot.ts --label before
 *     …change CSS, rebuild…
 *     pnpm exec tsx scripts/css-snapshot.ts --label after
 *     pnpm exec tsx scripts/css-snapshot.ts --compare before after
 *
 * `--check` captures the same label twice and reports any page that fails to
 * render identically to itself; those pages are nondeterministic (a d3 force
 * layout, say) and their diffs mean nothing.
 */
import { createHash } from "node:crypto";
import * as fsp from "node:fs/promises";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import connect from "connect";
import serveStatic from "serve-static";
import { ChromeBrowser, type ChromePage, findChrome } from "./build/math-layout/chrome";

/**
 * One page per feature family, chosen by density — see the greps in the refactor
 * plan. Between them these exercise every region of theme/style.css that has any
 * visual surface at all.
 */
const PAGES: readonly string[] = [
  "showcase", // margin comments + verso + d3 + symref, all at once
  "feat-comments", // margin comments (densest: 15 anchors)
  "feat-artifacts", // artifacts panel
  "feat-embeds", // embed figures and asset text
  "feat-typography", // prose, headings, lists, blockquote
  "feat-references", // citations and reference trees
  "00KF", // data tables (60 of them)
  "0002", // quiver diagrams (14)
  "006S", // Verso/Lean snippets (5)
  "006P", // footnotes and their hover previews
  "006R", // symref / notation
  "d3-demo", // d3 figures
  "index", // the site root, with its full TOC
];

/**
 * The three bands theme/style.css actually branches on: below the 1000px
 * grid switch, between it and the 1080px margin-comments rail, and above both.
 */
const WIDTHS: readonly number[] = [900, 1040, 1280];
const THEMES: readonly string[] = ["light", "dark"];

/**
 * The computed properties the style digest covers. A screenshot only sees what
 * paints: it cannot see a hover popover (visibility:hidden), the JS-built code
 * modal, or a rule that changed on an element currently off-screen. The digest
 * walks every element on the page and records these, so a specificity or layer
 * change that moves a value shows up whether or not it was visible.
 */
const DIGEST_PROPS: readonly string[] = [
  "color", "background-color", "border-top-width", "border-top-style", "border-top-color",
  "border-bottom-width", "border-left-width", "border-right-width",
  "border-top-left-radius", "box-shadow", "opacity", "visibility", "display", "position",
  "font-family", "font-size", "font-style", "font-weight", "line-height", "letter-spacing",
  "text-decoration-line", "text-decoration-style", "text-decoration-color", "text-align",
  "margin-top", "margin-bottom", "margin-left", "margin-right",
  "padding-top", "padding-bottom", "padding-left", "padding-right",
  "width", "height", "max-width", "min-width", "overflow-x", "overflow-y",
  "z-index", "transform", "filter", "content", "white-space", "flex-direction", "gap",
];

/**
 * Pages that do not render identically to themselves. `showcase` embeds d3
 * figures whose force layout is seeded from Math.random, so its geometry moves
 * between runs; --check found it and nothing else across 78 shots. Its diffs
 * carry no signal, so they are reported separately rather than counted as
 * changes. Everything showcase covers is covered deterministically elsewhere
 * (feat-comments, 006S, 006R, d3-demo), so this costs no coverage.
 */
const NOISY: ReadonlySet<string> = new Set(["showcase"]);

/** Tall pages are clipped here; past this a diff is unreadable anyway. */
const MAX_CAPTURE_PX = 6000;
/** Height of the emulated viewport before the full-page clip is applied. */
const VIEWPORT_HEIGHT = 1000;

/**
 * Animations and transitions are killed for the capture. They are the only
 * source of frame-timing nondeterminism on these pages, and suppressing them
 * identically in both runs keeps the comparison honest.
 */
const FREEZE_CSS = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}`;

interface Shot {
  readonly page: string;
  readonly theme: string;
  readonly width: number;
  readonly file: string;
  readonly digest: string;
  /** Hash of every element's computed style — sees what a screenshot cannot. */
  readonly styleDigest: string;
}

const shotName = (page: string, theme: string, width: number): string =>
  `${page}__${theme}__${width}.png`;

/** Serve the published site; pages reference assets by absolute /notes/… paths. */
async function serve(root: string): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = http.createServer(
    connect().use("/notes", serveStatic(path.join(root, "output", "notes"))),
  );
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** Evaluate an expression in the page and return its value. */
async function evaluate(session: ChromePage, expression: string): Promise<unknown> {
  const result = await session.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return (result["result"] as { value?: unknown } | undefined)?.value;
}

/**
 * Wait for the page to actually be finished: fonts resolved (KaTeX swaps its
 * own faces in), then two animation frames, then a settle beat for the
 * client-side KaTeX auto-render and the margin-comment rail to lay out.
 */
/**
 * Walks every element, records DIGEST_PROPS for each, and returns one line per
 * element. Identity is the element's position in document order plus its tag and
 * class, so a diff names what moved.
 */
const digestExpr = (props: readonly string[]): string => `(() => {
  const props = ${JSON.stringify(props)};
  const out = [];
  const all = document.querySelectorAll("*");
  let n = 0;
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.tagName === "SCRIPT" || el.tagName === "STYLE") continue;
    // Everything a d3 figure contains is the runtime's, not the stylesheet's:
    // --check showed both the SVG transform matrices and the number of overlay
    // buttons differing between two runs of an identical build. The figure
    // element itself is kept (its own box IS ours); its subtree is dropped. The
    // counter below counts KEPT elements, so dropping a varying number of them
    // shifts nothing after it.
    const fig = el.closest(".d3-figure");
    if (fig && fig !== el) continue;
    const cs = getComputedStyle(el);
    const vals = props.map((p) => cs.getPropertyValue(p));
    out.push(n++ + "|" + el.tagName + "." + (el.getAttribute("class") || "") + "|" + vals.join("|"));
  }
  return out.join(String.fromCharCode(10));
})()`;

const SETTLE_EXPR = `(async()=>{
  await document.fonts.ready;
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  await new Promise(r=>setTimeout(r,600));
  return document.documentElement.scrollHeight;
})()`;

/** Set the theme exactly the way forester.ts's applyTheme does. */
const themeExpr = (theme: string): string => `(()=>{
  const r=document.documentElement;
  r.setAttribute('data-theme',${JSON.stringify(theme)});
  r.style.colorScheme=${JSON.stringify(theme)};
  document.querySelector('ninja-keys')?.classList.toggle('dark',${JSON.stringify(theme === "dark")});
  let s=document.getElementById('__freeze');
  if(!s){s=document.createElement('style');s.id='__freeze';document.head.append(s);}
  s.textContent=${JSON.stringify(FREEZE_CSS)};
  return true;
})()`;

async function capture(
  session: ChromePage,
  origin: string,
  outDir: string,
  page: string,
  theme: string,
  width: number,
): Promise<Shot> {
  await session.send("Emulation.setDeviceMetricsOverride", {
    width,
    height: VIEWPORT_HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const loaded = session.once("Page.loadEventFired");
  await session.send("Page.navigate", { url: `${origin}/notes/${page}/` });
  await loaded;
  await evaluate(session, themeExpr(theme));
  await evaluate(session, SETTLE_EXPR);

  const metrics = await session.send("Page.getLayoutMetrics");
  const content = metrics["cssContentSize"] as { width?: number; height?: number } | undefined;
  const height = Math.min(Math.ceil(content?.height ?? VIEWPORT_HEIGHT), MAX_CAPTURE_PX);
  const shot = await session.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height, scale: 1 },
  });
  const data = shot["data"];
  if (typeof data !== "string") throw new Error(`no screenshot data for ${page}`);

  const bytes = Buffer.from(data, "base64");
  const file = shotName(page, theme, width);
  await fsp.writeFile(path.join(outDir, file), bytes);

  // The style digest is written as text so a mismatch can be diffed line by line
  // and name the element that moved, rather than only saying "something did".
  const raw = await evaluate(session, digestExpr(DIGEST_PROPS));
  const styles = typeof raw === "string" ? raw : "";
  await fsp.writeFile(path.join(outDir, `${file}.styles.txt`), styles);

  return {
    page, theme, width, file,
    digest: createHash("sha256").update(bytes).digest("hex"),
    styleDigest: createHash("sha256").update(styles).digest("hex"),
  };
}

async function run(root: string, outDir: string): Promise<readonly Shot[]> {
  const chrome = findChrome();
  if (!chrome) throw new Error("no Chrome found — set CHROME_BIN");
  await fsp.mkdir(outDir, { recursive: true });

  const site = await serve(root);
  const controller = new AbortController();
  const browser = await ChromeBrowser.launch(chrome, controller.signal);
  const session = await browser.newPage();
  const shots: Shot[] = [];
  try {
    await session.send("Page.enable");
    for (const page of PAGES) {
      for (const theme of THEMES) {
        for (const width of WIDTHS) {
          shots.push(await capture(session, site.origin, outDir, page, theme, width));
        }
      }
      process.stdout.write(`  ${page}\n`);
    }
  } finally {
    await browser.close();
    await site.close();
  }
  return shots;
}

const manifestPath = (dir: string): string => path.join(dir, "manifest.json");

type Digests = { pixels: ReadonlyMap<string, string>; styles: ReadonlyMap<string, string> };

async function readManifest(dir: string): Promise<Digests> {
  const raw = await fsp.readFile(manifestPath(dir), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`bad manifest in ${dir}`);
  const shots = parsed as Shot[];
  return {
    pixels: new Map(shots.map((s) => [s.file, s.digest] as const)),
    styles: new Map(shots.map((s) => [s.file, s.styleDigest ?? ""] as const)),
  };
}

const toDigests = (shots: readonly Shot[]): Digests => ({
  pixels: new Map(shots.map((s) => [s.file, s.digest] as const)),
  styles: new Map(shots.map((s) => [s.file, s.styleDigest] as const)),
});

const isNoisy = (file: string): boolean => NOISY.has(file.split("__")[0] ?? "");

/** One comparison pass over a digest map. Returns the count of real changes. */
function comparePass(
  label: string,
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): number {
  const changed: string[] = [];
  const noisy: string[] = [];
  const missing: string[] = [];
  for (const [file, want] of before) {
    const other = after.get(file);
    if (other === undefined) missing.push(file);
    else if (other === want) continue;
    else if (isNoisy(file)) noisy.push(file);
    else changed.push(file);
  }
  const added = [...after.keys()].filter((f) => !before.has(f));

  for (const [what, list] of [
    [`${label} CHANGED`, changed],
    [`${label} changed on a known-nondeterministic page (ignored)`, noisy],
    ["only in the first run", missing],
    ["only in the second run", added],
  ] as const) {
    if (list.length === 0) continue;
    process.stdout.write(`\n${list.length} ${what}:\n`);
    for (const file of list) process.stdout.write(`    ${file}\n`);
  }
  return changed.length + missing.length + added.length;
}

function compare(before: Digests, after: Digests): number {
  const real =
    comparePass("pixels", before.pixels, after.pixels) +
    comparePass("computed styles", before.styles, after.styles);
  process.stdout.write(
    real === 0
      ? `\n${before.pixels.size} shots, no meaningful change in pixels or computed styles\n`
      : `\n${real} meaningful change(s)\n`,
  );
  return real === 0 ? 0 : 1;
}

async function main(): Promise<number> {
  const root = path.resolve(__dirname, "..");
  const base = path.join(root, "build", "css-snapshots");
  const argv = process.argv.slice(2);

  const compareAt = argv.indexOf("--compare");
  if (compareAt !== -1) {
    const [a, b] = [argv[compareAt + 1], argv[compareAt + 2]];
    if (!a || !b) throw new Error("--compare needs two labels");
    return compare(await readManifest(path.join(base, a)), await readManifest(path.join(base, b)));
  }

  const labelAt = argv.indexOf("--label");
  const label = labelAt === -1 ? "default" : (argv[labelAt + 1] ?? "default");
  const selfCheck = argv.includes("--check");

  process.stdout.write(`capturing "${label}" (${PAGES.length} pages x ${THEMES.length} themes x ${WIDTHS.length} widths)\n`);
  const dir = path.join(base, label);
  const shots = await run(root, dir);
  await fsp.writeFile(manifestPath(dir), `${JSON.stringify(shots, null, 2)}\n`);
  process.stdout.write(`wrote ${shots.length} shots to ${path.relative(root, dir)}\n`);

  if (!selfCheck) return 0;
  process.stdout.write(`\nself-check: capturing "${label}" again to find nondeterministic pages\n`);
  const again = await run(root, path.join(base, `${label}__recheck`));
  return compare(toDigests(shots), toDigests(again));
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 2;
  },
);
