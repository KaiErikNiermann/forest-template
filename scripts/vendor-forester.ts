/**
 * Vendor what the notes forest takes from the VS Code extension's repository
 * (KaiErikNiermann/topos-vscode-forester):
 *
 * - `vendor/forester-core`: @forester/core, the shared Forester logic, built as
 *   CommonJS with declarations and linked as a dependency.
 * - `vendor/forester-lsp`: the Forester language server, one self-contained bundle
 *   (`main.js`, Node builtins only) that the dev server runs over stdio for the page
 *   editor's completion and hover (scripts/dev-lsp.ts).
 *
 * Each gets a manifest naming the commit it came from and a hash of what was copied.
 * The copies are committed, so CI and forests made from the template need no other
 * repository; a unit test checks each hash, so a hand edit of a copy fails the gate.
 *
 *   tsx scripts/vendor-forester.ts [path/to/vscode-forester] [--allow-dirty]
 *
 * The source defaults to FORESTER_EXTENSION_SOURCE, else ../../vscode-extensions/vscode-forester.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";

const VENDOR = path.resolve(__dirname, "..", "vendor");
export const VENDOR_DIRS = { core: path.join(VENDOR, "forester-core"), lsp: path.join(VENDOR, "forester-lsp") } as const;
const DEFAULT_SOURCE = path.resolve(__dirname, "..", "..", "..", "vscode-extensions", "vscode-forester");
/** Each build took a few seconds; a hung build must fail, not stall. */
const BUILD_TIMEOUT_MS = 120_000;
const REPO = "KaiErikNiermann/topos-vscode-forester";

export interface Manifest {
  readonly commit: string;
  readonly version: string;
  readonly contentHash: string;
  readonly source: string;
}

/** Every file under `dir` but the manifest, relative and sorted. */
const filesOf = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .filter((f) => f !== "manifest.json")
    .sort();

/** sha256 over each vendored file's path and bytes, in path order. */
export const contentHash = (dir: string): string => {
  const hash = createHash("sha256");
  for (const file of filesOf(dir)) hash.update(file).update("\0").update(readFileSync(path.join(dir, file))).update("\0");
  return hash.digest("hex");
};

const git = (cwd: string, args: readonly string[]): string =>
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- git on PATH, as for every other script here
  execFileSync("git", args, { cwd, encoding: "utf8", timeout: 30_000 }).trim();

const run = (cwd: string, cmd: string, args: readonly string[]): void => {
   
  execFileSync(cmd, args, { cwd, stdio: "inherit", timeout: BUILD_TIMEOUT_MS });
};

const writeManifest = (dir: string, commit: string, version: string, what: string): void => {
  const manifest: Manifest = { commit, version, contentHash: contentHash(dir), source: `${what} in ${REPO}` };
  writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
};

const fresh = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
};

const vendorCore = (source: string, commit: string): void => {
  const pkgDir = path.join(source, "forester-core");
  run(source, "pnpm", ["--filter", "@forester/core", "run", "build"]);
  const pkg = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8")) as { name: string; version: string; description: string; license: string };
  const dir = VENDOR_DIRS.core;
  fresh(dir);
  cpSync(path.join(pkgDir, "dist"), path.join(dir, "dist"), { recursive: true });
  cpSync(path.join(pkgDir, "README.md"), path.join(dir, "README.md"));
  const vendored = { name: pkg.name, version: pkg.version, private: true, description: pkg.description, license: pkg.license, main: "dist/index.js", types: "dist/index.d.ts" };
  writeFileSync(path.join(dir, "package.json"), `${JSON.stringify(vendored, null, 2)}\n`);
  writeManifest(dir, commit, pkg.version, "forester-core/");
};

const vendorLsp = (source: string, commit: string): void => {
  // The extension's own bundler, minified; it rebuilds the extension's out/ as a side effect.
  run(source, "node", ["esbuild.js", "--production"]);
  // The committed version: a version bump in progress in the working tree is not what was built from.
  const version = (JSON.parse(git(source, ["show", "HEAD:package.json"])) as { version: string }).version;
  const dir = VENDOR_DIRS.lsp;
  fresh(dir);
  cpSync(path.join(source, "out", "language", "main.js"), path.join(dir, "main.js"));
  cpSync(path.join(source, "LICENSE"), path.join(dir, "LICENSE"));
  writeManifest(dir, commit, version, "src/language/ (bundled to out/language/main.js)");
};

const main = (): void => {
  const args = process.argv.slice(2);
  const allowDirty = args.includes("--allow-dirty");
  const source = path.resolve(args.find((a) => !a.startsWith("--")) ?? process.env.FORESTER_EXTENSION_SOURCE ?? DEFAULT_SOURCE);
  if (!existsSync(path.join(source, "forester-core", "package.json"))) throw new Error(`no forester-core package in ${source}`);
  if (!allowDirty && git(source, ["status", "--porcelain", "--", "forester-core", "src/language"]) !== "") {
    throw new Error(`forester-core or src/language has uncommitted changes in ${source}: commit them first, or pass --allow-dirty`);
  }
  const commit = git(source, ["rev-parse", "HEAD"]);
  vendorCore(source, commit);
  vendorLsp(source, commit);
  process.stdout.write(`vendored @forester/core and the language server from ${commit.slice(0, 7)}\n`);
};

if (require.main === module) main();
