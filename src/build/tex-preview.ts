/**
 * One LaTeX drawing compiled on its own, for the dev editor's preview.
 *
 * The call (`\texfig!{…}`, `\align!{…}`, …) goes into a one-tree forest of its
 * own beside the real one, which links the macro trees the call's file imports
 * and uses the real forest.toml. `forester build` then makes the drawing the way
 * the full build does: the same macro expansion and preamble, the same
 * `latex` and `dvisvgm` commands and pass bound, so a preview is the figure the
 * build will make (a macro the call's own file defines with `\def` is the
 * exception: it is not in the preview's forest).
 *
 * Each distinct call has a folder `build/tex-preview/<key>/`, keyed by the
 * call and by the bytes of everything it reads, so an unchanged call is served
 * from it. Compiles run one at a time; the oldest folders are removed past
 * `KEEP`.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { texErrorSummary } from "./tex-source";

export type PreviewResult =
  | { readonly ok: true; readonly svg: string; readonly cached: boolean; readonly ms: number }
  | { readonly ok: false; readonly message: string; readonly log: string; readonly ms: number };

const KEEP = 60;
const TIMEOUT_MS = 120_000;
const IMPORT = /^\s*\\(?:import|export)\{([\w-]+)\}/gm;
const FALLBACK_IMPORT = "base-macros";

/** The trees `\import` and `\export` name, and the ones those name in turn: what forester has to read to expand the call. */
export const importClosure = (treesDir: string, first: readonly string[]): readonly string[] => {
  const seen = new Set<string>();
  const queue = [...first];
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const file = path.join(treesDir, `${name}.tree`);
    if (seen.has(name) || !existsSync(file)) continue;
    seen.add(name);
    for (const match of readFileSync(file, "utf8").matchAll(IMPORT)) queue.push(match[1] ?? "");
  }
  return [...seen].sort();
};

/** The macro trees a tree file imports (base-macros when it names none). */
export const importsOf = (treeText: string): readonly string[] => {
  const names = [...treeText.matchAll(IMPORT)].map((m) => m[1] ?? "");
  return names.length === 0 ? [FALLBACK_IMPORT] : names;
};

const digest = (...parts: readonly (string | Buffer)[]): string => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\0");
  return hash.digest("hex").slice(0, 24);
};

const run = (cwd: string): Promise<{ readonly code: number; readonly output: string }> =>
  new Promise((resolve) => {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- forester is expected on PATH, as for the build
    execFile("forester", ["build", "--no-theme", "forest.toml"], { cwd, timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : (typeof error.code === "number" ? error.code : 1);
      resolve({ code, output: `${stderr}${stdout}` });
    });
  });

const prune = (previewRoot: string): void => {
  const folders = readdirSync(previewRoot, { withFileTypes: true }).filter((e) => e.isDirectory())
    .map((e) => ({ dir: path.join(previewRoot, e.name), at: statSync(path.join(previewRoot, e.name)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  for (const old of folders.slice(KEEP)) rmSync(old.dir, { recursive: true, force: true });
};

const svgIn = (folder: string): string | null => {
  const resources = path.join(folder, "build", "resources");
  const file = existsSync(resources) ? readdirSync(resources).find((f) => f.endsWith(".svg")) : undefined;
  return file === undefined ? null : readFileSync(path.join(resources, file), "utf8");
};

/** The preview's forest: the real forest.toml, the macro trees linked, and one tree holding the call under the call's file's own imports. */
const lay = (folder: string, root: string, names: readonly string[], direct: readonly string[], call: string): void => {
  mkdirSync(path.join(folder, "trees"), { recursive: true });
  mkdirSync(path.join(folder, "assets"), { recursive: true });
  writeFileSync(path.join(folder, "forest.toml"), readFileSync(path.join(root, "forest.toml")));
  for (const name of names) symlinkSync(path.join(root, "trees", `${name}.tree`), path.join(folder, "trees", `${name}.tree`));
  writeFileSync(path.join(folder, "trees", "preview.tree"), `\\title{preview}\n${direct.map((n) => String.raw`\import{${n}}`).join("\n")}\n${call}\n`);
};

let queue: Promise<unknown> = Promise.resolve();
const inFlight = new Map<string, Promise<PreviewResult>>();

const compile = async (root: string, treeText: string, call: string): Promise<PreviewResult> => {
  const started = Date.now();
  const trees = path.join(root, "trees");
  const direct = importsOf(treeText).filter((n) => existsSync(path.join(trees, `${n}.tree`)));
  const names = importClosure(trees, direct.length === 0 ? [FALLBACK_IMPORT] : direct);
  const key = digest(call, readFileSync(path.join(root, "forest.toml")), ...names.map((n) => readFileSync(path.join(trees, `${n}.tree`))), ...direct);
  const previewRoot = path.join(root, "build", "tex-preview");
  const folder = path.join(previewRoot, key);
  const hit = svgIn(folder);
  if (hit !== null) {
    utimesSync(folder, new Date(), new Date());
    return { ok: true, svg: hit, cached: true, ms: Date.now() - started };
  }
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(previewRoot, { recursive: true });
  lay(folder, root, names, direct, call);
  const { code, output } = await run(folder);
  const svg = code === 0 ? svgIn(folder) : null;
  if (svg === null) {
    rmSync(folder, { recursive: true, force: true });
    const message = texErrorSummary(output);
    return { ok: false, message: message === "" ? "the compile produced no drawing" : message, log: output, ms: Date.now() - started };
  }
  prune(previewRoot);
  return { ok: true, svg, cached: false, ms: Date.now() - started };
};

/**
 * Compile `call` as it would be in a tree whose text is `treeText` (read for its
 * imports), under `root`. Never throws: a failed compile is `{ ok: false }`
 * with TeX's message and the whole report.
 */
export const compileTexPreview = (root: string, treeText: string, call: string): Promise<PreviewResult> => {
  const key = digest(root, treeText.length === 0 ? "" : importsOf(treeText).join(","), call);
  const existing = inFlight.get(key);
  if (existing !== undefined) return existing;
  const result = queue.then(() => compile(root, treeText, call)).catch((error: unknown): PreviewResult => {
    const log = error instanceof Error ? error.message : String(error);
    return { ok: false, message: "the preview could not run", log, ms: 0 };
  });
  queue = result;
  inFlight.set(key, result);
  void result.finally(() => inFlight.delete(key));
  return result;
};
