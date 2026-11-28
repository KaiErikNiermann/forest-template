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
 * Manifests, hashes and the hash check are shared with the other vendoring scripts
 * (vendoring.ts).
 *
 *   tsx scripts/vendor-forester.ts [path/to/vscode-forester] [--allow-dirty]
 *
 * The source defaults to FORESTER_EXTENSION_SOURCE, else ../../vscode-extensions/vscode-forester.
 */
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { committedVersion, fresh, git, requireCommitted, run, vendorArgs, VENDOR, writeManifest } from "./vendoring";

export const VENDOR_DIRS = { core: path.join(VENDOR, "forester-core"), lsp: path.join(VENDOR, "forester-lsp") } as const;
const DEFAULT_SOURCE = path.resolve(__dirname, "..", "..", "..", "vscode-extensions", "vscode-forester");
const REPO = "KaiErikNiermann/topos-vscode-forester";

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
  writeManifest(dir, { commit, version: pkg.version, source: `forester-core/ in ${REPO}` });
};

const vendorLsp = (source: string, commit: string): void => {
  // The extension's own bundler, minified; it rebuilds the extension's out/ as a side effect.
  run(source, "node", ["esbuild.js", "--production"]);
  const version = committedVersion(source);
  const dir = VENDOR_DIRS.lsp;
  fresh(dir);
  cpSync(path.join(source, "out", "language", "main.js"), path.join(dir, "main.js"));
  cpSync(path.join(source, "LICENSE"), path.join(dir, "LICENSE"));
  writeManifest(dir, { commit, version, source: `src/language/ (bundled to out/language/main.js) in ${REPO}` });
};

const main = (): void => {
  const { source, allowDirty } = vendorArgs(process.argv.slice(2), "FORESTER_EXTENSION_SOURCE", DEFAULT_SOURCE);
  if (!existsSync(path.join(source, "forester-core", "package.json"))) throw new Error(`no forester-core package in ${source}`);
  requireCommitted(source, ["forester-core", "src/language"], allowDirty);
  const commit = git(source, ["rev-parse", "HEAD"]);
  vendorCore(source, commit);
  vendorLsp(source, commit);
  process.stdout.write(`vendored @forester/core and the language server from ${commit.slice(0, 7)}\n`);
};

if (require.main === module) main();
