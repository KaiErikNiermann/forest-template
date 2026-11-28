import { createHash } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import connect from "connect";
import serveStatic from "serve-static";
import * as esbuild from "esbuild";
import { hashFiles } from "../hash";
import type { Stage, StageContext } from "../types";
import { ChromeBrowser, type ChromePage, findChrome } from "../math-layout/chrome";
import { indexAddresses, locate, type SourceLocation } from "../math-layout/sources";
import type { MathLayoutFinding } from "../math-layout/types";

/**
 * math-layout — warn about math that is legal but reads badly.
 *
 * Two defects, both invisible to every other gate in this build:
 *
 *   - a display block wider than the column, which the reader has to scroll
 *     sideways to finish;
 *   - an inline formula broken across two lines, which puts half an equation
 *     at the end of one line and the rest at the start of the next.
 *
 * Neither is a rendering failure, so `katex-check` (which renders in Node,
 * where there is no layout) passes them, and neither is visible in the source,
 * so no amount of parsing finds them. They need a layout engine, which is why
 * this stage drives a real headless Chrome over the published pages — see
 * math-layout/chrome.ts for why that is hand-rolled CDP rather than Playwright.
 *
 * **Advisory by design.** It warns and never fails. The forester-ci image has
 * no browser, so on CI `findChrome()` returns null and the stage reports that
 * it stood down rather than breaking a publish over cosmetics. Run it locally,
 * where a browser exists, before pushing:
 *
 *     pnpm exec tsx scripts/build.ts --only math-layout
 *
 * **The browser pass is cached, per page.** Driving ~880 pages costs seconds
 * where the rest of the build costs milliseconds, and the stage's inputs
 * include `trees/**\/*.tree`, so any edit at all used to pay it — including one
 * that changed no rendered output. The measurements are keyed on what the
 * browser actually reads (see `MeasurementCache`) and reused when that is
 * unchanged; source locations are re-derived from the trees every run, so
 * `file:line` still tracks an edit that shifts them. A whitespace edit is
 * ~0.2s, and an edit to one tree measures the handful of pages that tree
 * renders into rather than the whole forest.
 *
 * The preferred fixes, in order:
 *   - inline math that wraps  → promote it to a display block `##{…}`
 *   - a display block that overflows → break it into aligned rows with
 *     `\begin{aligned} … \\ … \end{aligned}`, or split it into two blocks
 * Both keep the math as selectable KaTeX; neither needs a LaTeX figure.
 */

const PAGES = "output/notes/**/index.html";
const TREES = "trees/**/*.tree";
const PROBE = "scripts/dev/math-layout-probe.ts";
const OUT_REL = "build/math-layout.json";
/**
 * Where the browser pass's raw measurements are kept between runs.
 *
 * Under `build/.cache/` with the stage hashes, so `pnpm clean` clears it and
 * `fs.glob` (which skips `.cache`) can never pick it up as somebody's input.
 */
const MEASUREMENTS_REL = "build/.cache/math-layout-measurements.json";
const CODE_DEPS = [
  PROBE,
  "scripts/build/stages/math-layout.ts",
  "scripts/build/math-layout/chrome.ts",
  "scripts/build/math-layout/sources.ts",
];

/**
 * The width the check judges at.
 *
 * A defect only exists relative to a column, and the column is a function of
 * the viewport, so the number has to be pinned or the report is not
 * reproducible. 1280 is the theme's full desktop layout — the widest the
 * content column ever gets (~683px), and therefore the most forgiving. Anything
 * flagged here is flagged on every narrower screen too.
 */
const VIEWPORT = { width: 1280, height: 1000 } as const;

/** Findings listed per kind before the console report elides. */
const SHOWN_PER_KIND = 12;

/**
 * How many tabs measure pages at once.
 *
 * The work is ~900 independent navigations of a local static server, so it is
 * latency-bound, not CPU-bound — one tab at a time left the machine idle for
 * over two minutes. Capped because each tab is a renderer process, and floored
 * at 2 so a single-core CI box still gets some overlap.
 */
const CONCURRENCY = Math.min(8, Math.max(2, Math.floor(os.cpus().length / 2)));

/** What the browser saw on one page, before any tree source is attached. */
interface Measurement extends MathLayoutFinding {
  readonly page: string;
}

/** One page to measure, and the sections the probe is allowed to look at. */
interface PageJob {
  /** Address, i.e. the directory the page sits in. */
  readonly page: string;
  /** Absolute path to the published HTML, carried so the cache key hashes the
   *  file that was actually measured rather than one reconstructed from `page`
   *  — output/notes is not always one level deep. */
  readonly file: string;
  readonly allowed: readonly string[];
}

/**
 * The browser pass's output, kept **per page** so an edit pays only for the
 * pages it actually changed.
 *
 * `code` covers what every page's measurements depend on globally — the probe
 * and driver source, and the viewport — so a change there invalidates the lot.
 * Everything else is per page, in `pages`.
 *
 * None of it covers tree bodies: a stage input hash that includes
 * `trees/**\/*.tree` invalidates on any edit, but what the browser measures is
 * the rendered page. Editing a comment or a space re-runs the stage and changes
 * nothing it measured.
 *
 * v1 kept a single key over every page, which meant one edited tree re-measured
 * all ~900 of them — the difference between a 0.2s stage and a 100s one, and
 * ~12GB of Chrome for the duration. Only pages whose own key moved are re-run
 * now.
 */
interface MeasurementCache {
  readonly version: 2;
  readonly code: string;
  readonly pages: Readonly<Record<string, PageMeasurements>>;
}

/** One page's measurements, and the digest of the inputs that produced them. */
interface PageMeasurements {
  readonly key: string;
  readonly measurements: readonly Measurement[];
}

interface ReportedFinding extends MathLayoutFinding {
  /** The page the worst measurement came from. */
  readonly page: string;
  /** How many in-scope pages showed this same defect. */
  readonly occurrences: number;
  readonly source: SourceLocation | null;
}

export interface MathLayoutReport {
  readonly version: 1;
  readonly viewportWidth: number;
  readonly pages: number;
  readonly findings: readonly ReportedFinding[];
}

/** `output/notes/00JC/index.html` → `00JC`. */
function pageOf(relPath: string): string {
  return path.basename(path.dirname(relPath));
}

/** Serve the published site on an ephemeral port; pages use absolute asset paths. */
async function serve(root: string): Promise<{ origin: string; close: () => Promise<void> }> {
  const app = connect().use("/notes", serveStatic(path.join(root, "output", "notes")));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: async () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** Compile the browser-side probe to a self-contained script to evaluate in-page. */
async function buildProbe(root: string): Promise<string> {
  const built = await esbuild.build({
    entryPoints: [path.join(root, PROBE)],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
  });
  const text = built.outputFiles[0]?.text;
  if (!text) throw new Error("esbuild produced no output for the math-layout probe");
  return text;
}

/** Navigate to one page, run the probe over `allowed` sections, return what it saw. */
async function probePage(
  session: ChromePage,
  probeScript: string,
  url: string,
  allowed: readonly string[],
): Promise<readonly MathLayoutFinding[]> {
  const loaded = session.once("Page.loadEventFired");
  await session.send("Page.navigate", { url });
  await loaded;
  await session.send("Runtime.evaluate", { expression: probeScript });
  const result = await session.send("Runtime.evaluate", {
    expression: `window.__mathLayoutProbe(${JSON.stringify(allowed)})`,
    awaitPromise: true,
    returnByValue: true,
  });
  const value = (result["result"] as { value?: unknown } | undefined)?.value;
  return Array.isArray(value) ? (value as MathLayoutFinding[]) : [];
}

/** address → every address written in the same tree file, for in-page scoping. */
function scopesByFile(
  index: ReadonlyMap<string, SourceLocation>,
): ReadonlyMap<string, readonly string[]> {
  const byFile = new Map<string, string[]>();
  for (const [address, { file }] of index) {
    const bucket = byFile.get(file) ?? [];
    bucket.push(address);
    byFile.set(file, bucket);
  }
  const byAddress = new Map<string, readonly string[]>();
  for (const [address, { file }] of index) byAddress.set(address, byFile.get(file) ?? [address]);
  return byAddress;
}

/** Collapse repeats of one defect, keeping the worst measurement of it. */
function dedupe(findings: readonly ReportedFinding[]): readonly ReportedFinding[] {
  const worst = new Map<string, ReportedFinding>();
  for (const finding of findings) {
    const key = `${finding.kind}\u0000${finding.section}\u0000${finding.tex}`;
    const seen = worst.get(key);
    if (!seen) {
      worst.set(key, finding);
      continue;
    }
    const isWorse =
      finding.kind === "overflow"
        ? finding.overflowPx > seen.overflowPx
        : finding.lines > seen.lines;
    worst.set(key, { ...(isWorse ? finding : seen), occurrences: seen.occurrences + 1 });
  }
  return [...worst.values()].sort((a, b) =>
    a.kind === b.kind
      ? b.overflowPx - a.overflowPx || b.lines - a.lines
      : a.kind.localeCompare(b.kind),
  );
}

function describe(finding: ReportedFinding): string {
  const where = finding.source
    ? `${finding.source.file}:${finding.source.line}`
    : `${finding.page} [${finding.section}]`;
  const what =
    finding.kind === "overflow"
      ? `overflows its ${finding.columnPx}px column by ${finding.overflowPx}px`
      : `inline math breaks across ${finding.lines} lines`;
  return `${where} — ${what}: ${finding.tex.slice(0, 90)}`;
}

function report(ctx: StageContext, findings: readonly ReportedFinding[]): void {
  const overflow = findings.filter((f) => f.kind === "overflow");
  const wrap = findings.filter((f) => f.kind === "wrap");
  if (findings.length === 0) {
    ctx.logger.info(
      `math-layout: no overflowing blocks or wrapped inline math at ${VIEWPORT.width}px`,
    );
    return;
  }
  for (const [label, group, fix] of [
    ["overflowing display block", overflow, String.raw`split into \begin{aligned} rows, or two blocks`],
    ["wrapped inline formula", wrap, "promote to a display block ##{…}"],
  ] as const) {
    if (group.length === 0) continue;
    ctx.logger.warn(`${group.length} ${label}(s) — ${fix}`);
    for (const finding of group.slice(0, SHOWN_PER_KIND)) {
      ctx.logger.warn(`    ${describe(finding)}`);
    }
    if (group.length > SHOWN_PER_KIND) {
      ctx.logger.warn(`    (+${group.length - SHOWN_PER_KIND} more — see ${OUT_REL})`);
    }
  }
}

/**
 * The expensive half: serve the site, drive `CONCURRENCY` tabs over `jobs`, and
 * return what they saw, keyed by page. Knows nothing about tree sources — the
 * caller attaches those afterwards, which is what makes the result cacheable.
 *
 * A page that could not be measured is absent from the result rather than
 * present-and-empty, so it is left out of the cache and retried next run
 * instead of being remembered as clean.
 */
async function measure(
  ctx: StageContext,
  chrome: string,
  jobs: readonly PageJob[],
): Promise<ReadonlyMap<string, readonly Measurement[]>> {
  const probeScript = await buildProbe(ctx.root);
  const site = await serve(ctx.root);
  const browser = await ChromeBrowser.launch(chrome, ctx.signal);
  const byPage = new Map<string, readonly Measurement[]>();
  let next = 0;

  const worker = async (session: ChromePage): Promise<void> => {
    await session.send("Page.enable");
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    for (;;) {
      ctx.signal.throwIfAborted();
      // `next++` is atomic here: workers only interleave at an await, so no
      // two ever claim the same index.
      const job = jobs[next++];
      if (!job) return;
      let seen: readonly MathLayoutFinding[];
      try {
        seen = await probePage(session, probeScript, `${site.origin}/notes/${job.page}/`, job.allowed);
      } catch (error) {
        // One unmeasurable page must not cost the report on the other 800.
        ctx.logger.warn(
          `math-layout: could not measure ${job.page} — ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      byPage.set(job.page, seen.map((finding) => ({ ...finding, page: job.page })));
    }
  };

  try {
    const lanes = Math.min(CONCURRENCY, Math.max(1, jobs.length));
    const sessions = await Promise.all(Array.from({ length: lanes }, async () => browser.newPage()));
    await Promise.all(sessions.map(async (session) => worker(session)));
  } finally {
    await browser.close();
    await site.close();
  }

  return byPage;
}

/**
 * Digest of what every page's measurements depend on in common: the probe and
 * driver source, and the viewport a defect is judged against. A change here
 * invalidates every page at once, which is what it should do.
 */
async function codeKey(ctx: StageContext): Promise<string> {
  const code = await hashFiles(ctx.root, await ctx.fs.glob(CODE_DEPS));
  if (process.env["MATH_LAYOUT_DEBUG_KEY"]) {
    ctx.logger.info(`key parts: code=${code.slice(0, 12)}`);
  }
  return createHash("sha256")
    .update(`math-layout/v2\0${code}\0${VIEWPORT.width}x${VIEWPORT.height}\0`)
    .digest("hex");
}

/**
 * Digest of one page's own inputs: its rendered HTML, and the scoping the probe
 * is given. The scoping is part of the question being asked, so a subtree
 * moving between tree files re-measures the pages it moved between even though
 * their bytes are untouched.
 */
async function pageKey(root: string, job: PageJob): Promise<string> {
  const html = await hashFiles(root, [job.file]);
  return createHash("sha256").update(`${html}\0${job.allowed.join(",")}\0`).digest("hex");
}

async function readMeasurements(ctx: StageContext): Promise<MeasurementCache | null> {
  const abs = path.join(ctx.root, MEASUREMENTS_REL);
  if (!(await ctx.fs.exists(abs))) return null;
  try {
    // Parsed as unknown and narrowed: this is a file on disk, so its shape is
    // an assumption, not a fact. A v1 file is not upgradeable — it never
    // recorded which page a measurement belonged to — so it fails the check and
    // is measured once.
    const parsed: unknown = JSON.parse((await ctx.fs.read(abs)).toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { version, code, pages } = parsed as Record<string, unknown>;
    if (version !== 2 || typeof code !== "string") return null;
    if (typeof pages !== "object" || pages === null) return null;

    // Per-entry, because a half-written entry would otherwise surface as a
    // crash in the report rather than as a cache miss.
    const entries: Record<string, PageMeasurements> = {};
    for (const [page, entry] of Object.entries(pages as Record<string, unknown>)) {
      if (typeof entry !== "object" || entry === null) return null;
      const { key, measurements } = entry as Record<string, unknown>;
      if (typeof key !== "string" || !Array.isArray(measurements)) return null;
      entries[page] = { key, measurements: measurements as readonly Measurement[] };
    }
    return { version: 2, code, pages: entries };
  } catch {
    // A truncated or hand-edited cache is not worth failing over — re-measure.
    return null;
  }
}

async function writeMeasurements(ctx: StageContext, cache: MeasurementCache): Promise<void> {
  const abs = path.join(ctx.root, MEASUREMENTS_REL);
  await ctx.fs.mkdir(path.dirname(abs));
  await ctx.fs.write(abs, `${JSON.stringify(cache)}\n`);
}

async function write(ctx: StageContext, report_: MathLayoutReport): Promise<void> {
  const outAbs = path.join(ctx.root, OUT_REL);
  await ctx.fs.mkdir(path.dirname(outAbs));
  await ctx.fs.write(outAbs, `${JSON.stringify(report_, null, 2)}\n`);
}

export const mathLayout: Stage<"math-layout"> = {
  name: "math-layout",
  // Not needed to show a page: after the page stages (types.ts, Stage.background).
  background: true,
  dependsOn: ["publish"],
  inputs: [PAGES, TREES, ...CODE_DEPS],
  outputs: [OUT_REL],
  // Every `.tree` edit invalidates this stage, and even with the per-page cache
  // a first run costs orders of magnitude more than the rest of the build put
  // together — and ~12GB of Chrome while it lasts, which is enough to swap an
  // editor out from under you. Advisory checks do not belong in an edit→rebuild
  // loop, so this is opt-in: `--only math-layout`, or `--with-manual`.
  manualOnly: true,
  run: async (ctx) => {
    const pageFiles = await ctx.fs.glob([PAGES]);
    const treeFiles = await ctx.fs.glob([TREES]);
    const addresses = indexAddresses(
      await Promise.all(
        treeFiles.map(async (abs) => ({
          relPath: path.relative(ctx.root, abs),
          text: (await ctx.fs.read(abs)).toString("utf8"),
        })),
      ),
    );
    const scopes = scopesByFile(addresses);

    // Only pages backed by a tree are in scope — a published page with none
    // behind it (the graph view, say) has nothing this check owns.
    const jobs: readonly PageJob[] = pageFiles.flatMap((file) => {
      const page = pageOf(path.relative(ctx.root, file));
      const allowed = scopes.get(page.toLowerCase());
      return allowed ? [{ page, file, allowed }] : [];
    });

    const code = await codeKey(ctx);
    const cached = await readMeasurements(ctx);
    const reusable = cached?.code === code ? cached.pages : {};

    const keyed = await Promise.all(
      jobs.map(async (job) => ({ job, key: await pageKey(ctx.root, job) })),
    );
    const stale = keyed.filter(({ job, key }) => reusable[job.page]?.key !== key);

    let fresh: ReadonlyMap<string, readonly Measurement[]> = new Map();
    if (stale.length === 0) {
      ctx.logger.info(
        `published pages unchanged — reusing ${keyed.length} page(s) of measurements, skipping the browser pass`,
      );
    } else {
      const chrome = findChrome();
      if (!chrome) {
        ctx.logger.warn(
          "math-layout: no Chrome found (set CHROME_BIN to override) — skipping the layout check",
        );
        await write(ctx, { version: 1, viewportWidth: VIEWPORT.width, pages: 0, findings: [] });
        return;
      }
      ctx.logger.info(`measuring ${stale.length} changed page(s) of ${keyed.length}`);
      fresh = await measure(ctx, chrome, stale.map(({ job }) => job));
    }

    // Rebuilt from `keyed`, so a page dropped from the site drops out of the
    // cache; a page that failed to measure lands in neither branch and is
    // retried next run rather than remembered as clean.
    const pages: Record<string, PageMeasurements> = {};
    for (const { job, key } of keyed) {
      const measured = fresh.get(job.page);
      const entry = measured ? { key, measurements: measured } : reusable[job.page];
      if (entry) pages[job.page] = entry;
    }
    await writeMeasurements(ctx, { version: 2, code, pages });

    // Workers finish out of order and `dedupe` keeps the first of equally-bad
    // measurements, so sort before reporting or the report churns run to run.
    const measurements = Object.values(pages)
      .flatMap((entry) => entry.measurements)
      .sort((a, b) => a.page.localeCompare(b.page) || a.section.localeCompare(b.section));

    // Source locations are re-derived from the trees every run, cached
    // measurements or not: an edit that shifts line numbers has to move the
    // report's file:line pointers even when nothing needed re-measuring.
    const deduped = dedupe(
      measurements.map((m) => ({ ...m, occurrences: 1, source: locate(addresses, m.section) })),
    );
    await write(ctx, {
      version: 1,
      viewportWidth: VIEWPORT.width,
      pages: pageFiles.length,
      findings: deduped,
    });
    report(ctx, deduped);
  },
};
