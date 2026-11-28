import * as path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Stage } from "../types";
import { hashFiles } from "../hash";
import { locateAll } from "../source-links/locate";
import {
  SOURCE_LINKS,
  deriveHost,
  deriveHostFromRemote,
  editorTemplate,
  forestUrl,
  hostTemplate,
} from "../source-links/config";

/**
 * source-map — build `output/notes/source-map.json`, the address → (file, line)
 * lookup behind the "open this tree's source" button in every header.
 *
 * Why a fetched registry rather than an href baked into each header: the xslt
 * stage is per-page incremental and keyed on `index.xml` content, but a line
 * shift (inserting a blank line above a subtree) changes no XML at all. Baked
 * line numbers would therefore go stale, and the only fix — folding the line
 * index into the stage fingerprint — re-renders all ~875 pages on every tree
 * edit. One small lazily-fetched file keeps both properties: always current,
 * and the page render stays untouched.
 *
 * Published output carries only repo-relative paths. The absolute checkout root
 * an editor URI needs is supplied at serve time by the dev server
 * (`window.__devRoot`), so it never leaves this machine.
 */

const TREES = "trees/**/*.tree";
const OUT_REL = "output/notes/source-map.json";

const CODE_DEPS = [
  "vendor/forester-core/dist/*.js",
  "scripts/build/source-links/*.ts",
  "scripts/build/stages/source-map.ts",
];

/** The branch CI publishes from; the deploy workflow only ever builds `main`. */
const PUBLISHED_REF = "main";

/** `origin`'s URL, or null when there is no repo/remote (a fresh template copy). */
const originRemote = async (root: string): Promise<string | null> => {
  try {
    const { stdout } = await promisify(execFile)("git", ["remote", "get-url", "origin"], { cwd: root });
    return stdout.trim() || null;
  } catch {
    return null;
  }
};

/** `[path, line]` pairs rather than objects: ~900 entries, and it halves the file. */
export type SourceEntry = readonly [file: string, line: number];

export interface SourceMap {
  readonly version: 1;
  /** `{path}`/`{line}` template for the code host, or null when not configured. */
  readonly host: string | null;
  /** `{root}`/`{path}`/`{line}` template used when a dev server supplies a root. */
  readonly editor: string;
  readonly entries: Readonly<Record<string, SourceEntry>>;
}

export const sourceMap: Stage<"source-map"> = {
  name: "source-map",
  // Not needed to show a page: after the page stages (types.ts, Stage.background).
  background: true,
  // Ordered after forester so output/notes/ exists and has been normalised;
  // nothing in the map actually comes from forester's output.
  dependsOn: ["forester"],
  inputs: [TREES, "forest.toml", ...CODE_DEPS],
  outputs: [OUT_REL],
  cacheKey: async (ctx) => {
    const trees = await ctx.fs.glob([TREES]);
    const deps = await ctx.fs.glob(CODE_DEPS);
    return hashFiles(ctx.root, [...trees, ...deps, path.join(ctx.root, "forest.toml")]);
  },
  run: async (ctx) => {
    const paths = await ctx.fs.glob([TREES]);
    const files = await Promise.all(
      paths.map(async (abs) => ({
        relPath: path.relative(ctx.root, abs).split(path.sep).join("/"),
        source: (await ctx.fs.read(abs)).toString("utf-8"),
      })),
    );

    // "auto": prefer the git remote (exact owner case, any known forge), and fall
    // back to inferring the repo from a github.io Pages url.
    let host = SOURCE_LINKS.host === "auto" ? null : SOURCE_LINKS.host;
    if (SOURCE_LINKS.host === "auto") {
      const remote = await originRemote(ctx.root);
      const toml = (await ctx.fs.read(path.join(ctx.root, "forest.toml"))).toString("utf-8");
      host =
        (remote === null ? null : deriveHostFromRemote(remote, PUBLISHED_REF)) ??
        deriveHost(forestUrl(toml), PUBLISHED_REF);
    }
    if (host === null && SOURCE_LINKS.host !== null) {
      ctx.logger.warn(
        "source-map: no code host derived from the git remote or forest.toml url — published pages will show no source button",
      );
    }

    const entries: Record<string, SourceEntry> = {};
    for (const [key, loc] of [...locateAll(files)].sort(([a], [b]) => a.localeCompare(b))) {
      entries[key] = [loc.file, loc.line];
    }

    const payload: SourceMap = {
      version: 1,
      host: hostTemplate(host),
      editor: editorTemplate(SOURCE_LINKS.editor),
      entries,
    };
    const outAbs = path.join(ctx.root, OUT_REL);
    await ctx.fs.mkdir(path.dirname(outAbs));
    await ctx.fs.write(outAbs, `${JSON.stringify(payload)}\n`);
    ctx.logger.info(
      `source map: ${Object.keys(entries).length} address(es) from ${files.length} file(s) → ${OUT_REL}`,
    );
  },
};
