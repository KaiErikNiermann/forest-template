import { randomUUID } from "node:crypto";
import { promises as fsp, constants as fsConstants } from "node:fs";
import * as path from "node:path";
import picomatch from "picomatch";

const SKIP_DIRS: ReadonlySet<string> = new Set([".git", "node_modules", ".lake", "_out", ".cache"]);

/**
 * Walk `root` and yield every file path relative to `root`, skipping common
 * heavy directories. Used by `glob` below. A symlink to a directory is
 * followed, unless its target is a directory already being walked above it
 * (a cycle), which is skipped; any other symlink is yielded as a file.
 * `ancestors` holds the real paths of the directories on the current chain.
 */
const walk = async function* (
  root: string,
  rel: string = "",
  ancestors: ReadonlySet<string> | null = null,
): AsyncIterable<string> {
  const here = path.join(root, rel);
  let entries: import("node:fs").Dirent[];
  let real: string;
  try {
    real = await fsp.realpath(here);
    entries = await fsp.readdir(here, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const chain = new Set(ancestors).add(real);
  for (const ent of entries) {
    if (ent.isDirectory() || (ent.isSymbolicLink() && (await isDirectoryLink(path.join(here, ent.name))))) {
      if (SKIP_DIRS.has(ent.name)) continue;
      const child = path.join(rel, ent.name);
      if (ent.isSymbolicLink() && chain.has(await fsp.realpath(path.join(root, child)))) continue;
      yield* walk(root, child, chain);
    } else if (ent.isFile() || ent.isSymbolicLink()) {
      yield path.join(rel, ent.name);
    }
  }
};

/** Whether the symlink at `p` points at a directory (a dangling link does not). */
const isDirectoryLink = async (p: string): Promise<boolean> => {
  try {
    return (await fsp.stat(p)).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
};

// Classify patterns by their static prefix (`picomatch.scan`): exact paths (no
// glob magic), the base dirs of scoped globs, and whether any pattern (e.g.
// `**/*.ts`) has an empty prefix and thus forces a whole-tree walk.
interface PatternScan {
  readonly exactPaths: readonly string[];
  readonly baseDirs: string[];
  readonly walkWholeTree: boolean;
}
const scanPatterns = (patterns: readonly string[]): PatternScan => {
  const exactPaths: string[] = [];
  const baseDirs: string[] = [];
  let walkWholeTree = false;
  for (const p of patterns) {
    const { base, glob } = picomatch.scan(p);
    if (glob === "") exactPaths.push(base);
    else if (base === "" || base === ".") walkWholeTree = true;
    else baseDirs.push(base);
  }
  return { exactPaths, baseDirs, walkWholeTree };
};

/**
 * Glob a set of patterns against the filesystem rooted at `root`.
 * Patterns are interpreted relative to `root` (so `lean/**\/*.lean`,
 * not `/abs/lean/**\/*.lean`). Returns absolute paths sorted lexically.
 */
export const makeGlob = (root: string) => async (patterns: readonly string[]): Promise<readonly string[]> => {
  if (patterns.length === 0) return [];
  const matchers = patterns.map((p) =>
    picomatch(p, { dot: true, nocase: false }),
  );

  const matches: string[] = [];
  const pushIfMatch = (rel: string): void => {
    const relPosix = rel.split(path.sep).join("/");
    if (matchers.some((m) => m(relPosix))) {
      matches.push(path.join(root, rel));
    }
  };

  // Rather than walking the whole tree for every call, use each pattern's static
  // prefix to walk only the subtrees that could contain matches — a pattern
  // scoped to `theme/` never descends into `output/` or `lean/`. Results are
  // identical to a full walk; only the set of directories visited shrinks.
  const { exactPaths, baseDirs, walkWholeTree } = scanPatterns(patterns);

  if (walkWholeTree) {
    for await (const rel of walk(root)) pushIfMatch(rel);
    return [...new Set(matches)].sort();
  }

  for (const ep of exactPaths) {
    try {
      const st = await fsp.stat(path.join(root, ep));
      if (st.isDirectory()) baseDirs.push(ep);
      else pushIfMatch(ep);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
  }

  for (const base of collapseNestedBases(baseDirs)) {
    for await (const rel of walk(root, base)) pushIfMatch(rel);
  }
  // An exact-path match and a base-dir walk can surface the same file; dedup so
  // the result is the identical set a single whole-tree walk would produce.
  return [...new Set(matches)].sort();
};

/**
 * Drop any base that is nested under another base — walking the ancestor
 * already covers it, so we'd otherwise traverse the subtree twice.
 */
const collapseNestedBases = (bases: readonly string[]): readonly string[] => {
  const sorted = [...new Set(bases)].sort();
  const kept: string[] = [];
  for (const b of sorted) {
    if (kept.some((k) => b === k || b.startsWith(`${k}/`))) continue;
    kept.push(b);
  }
  return kept;
};

export const copy = async (src: string, dst: string): Promise<void> => {
  await fsp.mkdir(path.dirname(dst), { recursive: true });
  await fsp.copyFile(src, dst);
};

export const read = (p: string): Promise<Buffer> => fsp.readFile(p);

/**
 * Write `p` whole or not at all: to a dotfile beside it, then renamed over it.
 * A plain writeFile truncates first, so a reader in between (the dev server
 * serving source-map.json to a page while a background stage rewrites it) gets
 * a torn file; a rename is atomic on one filesystem.
 */
export const write = async (p: string, data: Buffer | string): Promise<void> => {
  const dir = path.dirname(p);
  await fsp.mkdir(dir, { recursive: true });
  const temporary = path.join(dir, `.${path.basename(p)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await fsp.writeFile(temporary, data);
    await fsp.rename(temporary, p);
  } catch (error) {
    await fsp.rm(temporary, { force: true });
    throw error;
  }
};

export const mkdir = (p: string): Promise<void> => fsp.mkdir(p, { recursive: true }).then(() => {});

export const rmrf = (p: string): Promise<void> => fsp.rm(p, { recursive: true, force: true });

export const exists = async (p: string): Promise<boolean> => {
  try {
    await fsp.access(p, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
};

/** Convenience: build the bundle of fs helpers used by StageContext. */
export const makeFsBundle = (root: string) =>
  ({
    glob: makeGlob(root),
    copy,
    read,
    write,
    mkdir,
    rmrf,
    exists,
  }) as const;
