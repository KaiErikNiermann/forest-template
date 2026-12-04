import type { StagePart } from "../build-run";
import { foresterPart } from "../forester-phases";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import * as path from "node:path";
import { hashFiles } from "../hash";
import type { Stage, StageContext } from "../types";

// Forester writes each tree's XML into `output/<segment>/`, where <segment> is
// the last path component of `forest.toml`'s `url` (or `output/` itself when the
// url has no path, e.g. http://localhost/). The rest of this pipeline is written
// against a canonical `output/notes/`, so we normalise forester's output there
// after every build. The on-disk directory name is irrelevant to the deployed
// site — inter-tree links are baked from `config.url`, not from this path — so a
// forest published at any URL still builds correctly.
function siteSegment(root: string): string {
  try {
    const toml = readFileSync(path.join(root, "forest.toml"), "utf-8");
    const match = /^\s*url\s*=\s*["']([^"']*)["']/m.exec(toml);
    if (!match?.[1]) return "";
    // Last non-empty path component: "/forester-test/" → "forester-test", "/" → "".
    const pathname = new URL(match[1]).pathname;
    return /([^/]+)\/*$/.exec(pathname)?.[1] ?? "";
  } catch {
    return "";
  }
}

/** Larger than any redirect shim forester writes (html_redirect: a meta refresh and a charset). */
const SHIM_MAX_BYTES = 4096;

async function normaliseOutputDir(ctx: StageContext): Promise<void> {
  const segment = siteSegment(ctx.root);
  if (segment === "notes") return; // already canonical

  const outRoot = path.join(ctx.root, "output");
  const notesDir = path.join(outRoot, "notes");
  // Named segment → move `output/<segment>/*`; pathless url → forester wrote its
  // per-tree dirs to `output/` itself, so move everything except `notes`.
  const fromDir = segment ? path.join(outRoot, segment) : outRoot;
  if (segment && !existsSync(fromDir)) return;

  await mkdir(notesDir, { recursive: true });
  for (const name of await readdir(fromDir)) {
    if (!segment && name === "notes") continue;
    const dst = path.join(notesDir, name);
    await rm(dst, { recursive: true, force: true });
    await rename(path.join(fromDir, name), dst);
  }
  if (segment) await rm(fromDir, { recursive: true, force: true });
  ctx.logger.info(`normalised forester output (output/${segment || "."}) → output/notes`);
}

/**
 * The addresses forester produces a page for: every tree file and every inline
 * `\\subtree[addr]`, as listed in the `forest.json` its build writes (the
 * same manifest `forester query all` prints, without a second forester run of
 * ~0.5 s). Not read from the output folders, where a removed tree's page looks
 * like a live one (forester does not rewrite unchanged pages, so file times do
 * not tell them apart either). Null when there is no usable list: then nothing
 * may be pruned.
 */
export async function producedAddresses(notesDir: string): Promise<ReadonlySet<string> | null> {
  try {
    const trees: unknown = JSON.parse(await readFile(path.join(notesDir, "forest.json"), "utf-8"));
    if (!Array.isArray(trees) || trees.length === 0) return null;
    return new Set(trees.map((t: { uri: string }) => t.uri));
  } catch {
    return null;
  }
}

/**
 * Remove the folders of tree pages forester no longer produces.
 *
 * Forester only writes pages, so the page of a removed tree or inline
 * `\\subtree[addr]` stays in `output/notes/` and keeps being served and linked.
 * A tree page is a folder holding an `index.xml`; one whose address is not in
 * `produced` goes. Folders without an `index.xml` (graph, flow pages, assets)
 * are never touched. Returns the removed addresses.
 */
export async function pruneStalePages(
  notesDir: string,
  produced: ReadonlySet<string>,
): Promise<string[]> {
  const names = await readdir(notesDir).catch(() => []);
  const stale = names.filter((addr) => !produced.has(addr) && existsSync(path.join(notesDir, addr, "index.xml")));
  await Promise.all(stale.map((addr) => rm(path.join(notesDir, addr), { recursive: true, force: true })));
  return stale.sort();
}

/**
 * Forester stage: compile .tree → XML. Run with --no-theme: `theme-sync` puts
 * the theme files pages load into output/notes/. Presentation is the TS
 * renderer (src/build/render/), so no XSLT is involved.
 */
/**
 * The `forester` that `ctx.exec` will run: the first on PATH. Its bytes are part
 * of the cache key, because a new compiler changes the output of unchanged
 * trees (source spans were added that way) and would otherwise be skipped.
 */
const foresterBinary = (): string | null => {
  for (const dir of (process.env["PATH"] ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, "forester");
    if (dir !== "" && existsSync(candidate)) return candidate;
  }
  return null;
};

const INPUTS = [
  "trees/**/*.tree",
  // A forest may link Markdown files into trees/ (a converter such as
  // forester-pandoc turns them into trees at build time). Hashing a symlink
  // reads the file it points to, so editing the original rebuilds the stage.
  "trees/**/*.md",
  "trees/**/*.markdown",
  "theme/**/*.css",
  "forest.toml",
];

export const forester: Stage<"forester"> = {
  name: "forester",
  dependsOn: [],
  inputs: INPUTS,
  outputs: [
    "output/notes/**/index.xml",
  ],
  cacheKey: async (ctx) => {
    const binary = foresterBinary();
    return createHash("sha256")
      .update(await hashFiles(ctx.root, await ctx.fs.glob(INPUTS)))
      .update(binary === null ? "no forester on PATH" : readFileSync(binary))
      .digest("hex");
  },
  run: async (ctx) => {
    // --no-theme: forester would delete output/notes/{flow,graph} (their stages'
    // outputs) and copy all of theme/, its dev node_modules too (153 MB, 12.6k
    // files, about 0.4 s a build); theme-sync copies the four things pages load.
    // The default GC: o=400 (a lazier major GC) was about 0.2 s faster here but
    // took two thirds more memory (830 vs 500 MB peak; o=200: 630 MB, 0.13 s
    // faster), measured 2026-11-27 on this forest; not worth it.
    // FORESTER_INCREMENTAL=1: render only the pages whose recorded reads changed
    // (forester build --incremental, verifying traces in build/render-trace).
    // Set for the dev server's and bench-edit's rebuilds (spawn-build.ts); off
    // for `just build` and CI: the full render is the reference it is checked
    // against (src/forester-incremental-check.ts).
    const incremental = process.env["FORESTER_INCREMENTAL"] === "1" ? ["--incremental"] : [];
    // FORESTER_PHASES=1: forester reports its own phases (parse, evaluate,
    // LaTeX jobs, render) on stderr, shown inside its call in the build panel.
    const inner: StagePart[] = [];
    try {
      await ctx.exec("forester", ["build", "--no-theme", "--persist-tex", ...incremental, "forest.toml"], {
        env: { FORESTER_PHASES: "1" },
        onStderrLine: (line) => {
          const part = foresterPart(line, "forester build");
          if (part !== null) inner.push(part);
          return part !== null;
        },
      });
    } finally {
      // After the call's own part, so they list under it.
      for (const part of inner) ctx.part(part);
    }

    // forester's output dir follows forest.toml's url; canonicalise it to
    // output/notes/ (what every downstream stage reads) before touching it.
    await ctx.time("normalise output dir", () => normaliseOutputDir(ctx));

    const notesDir = path.join(ctx.root, "output", "notes");
    const removed = await ctx.time("prune stale pages", async () => {
      const produced = await producedAddresses(notesDir);
      if (produced === null) { ctx.logger.warn("forest.json lists no trees: no stale pages pruned"); return []; }
      return pruneStalePages(notesDir, produced);
    });
    if (removed.length > 0) ctx.logger.info(`removed ${removed.length} page(s) forester no longer produces: ${removed.join(", ")}`);

    // Forester's legacy client-side-XSLT serving model writes a per-note
    // index.html that meta-refreshes the browser to index.xml (which carries an
    // <?xml-stylesheet href="default.xsl"?> PI for a stylesheet we no longer
    // ship). Those shims land in output/notes/<id>/index.html — the `publish`
    // target — and would otherwise clobber the rendered HTML and serve a broken
    // page. Strip them so `publish` is the sole producer of per-note index.html;
    // their deletion changes publish's input hash AND removes its declared
    // outputs, so publish re-renders the real HTML next. Spare the forest-root
    // landing redirect (output/notes/index.html → /notes/index/), which targets
    // the rendered page, not .xml. (Belt-and-suspenders: once forester is built
    // with `presentation = "external"` these shims aren't emitted at all.)
    let stripped = 0;
    await ctx.time("strip redirect shims", async () => {
      const htmls = await ctx.fs.glob(["output/notes/**/index.html"]);
      await Promise.all(htmls.map(async (f) => {
        // A shim is a few hundred bytes; a rendered page is far larger. Only small
        // files are read: reading every page at once, to find shims that external
        // presentation no longer writes, held all 620 MB of them in memory
        // (the stage peaked at 1.08 GB, measured 2026-11-27).
        if ((await stat(f)).size > SHIM_MAX_BYTES) return;
        const body = (await ctx.fs.read(f)).toString("utf-8");
        if (/http-equiv="refresh"/i.test(body) && /url=[^"']*index\.xml/i.test(body)) {
          await ctx.fs.rmrf(f);
          stripped += 1;
        }
      }));
    });
    if (stripped > 0) ctx.logger.info(`stripped ${stripped} legacy XSLT redirect shim(s)`);
  },
};
