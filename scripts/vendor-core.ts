/**
 * Vendor @forester/core into vendor/forester-core: build the package in the VS Code
 * extension's repository (its forester-core/ workspace package), copy the built
 * CommonJS and declarations here, and write a manifest naming the commit it came
 * from with a hash of what was copied. The copy is committed, so CI and forests made
 * from the template build without the extension's repository; a unit test checks the
 * hash, so a hand edit of the copy fails the gate.
 *
 *   tsx scripts/vendor-core.ts [path/to/vscode-forester] [--allow-dirty]
 *
 * The source defaults to FORESTER_CORE_SOURCE, else ../../vscode-extensions/vscode-forester.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";

export const VENDOR_DIR = path.resolve(__dirname, "..", "vendor", "forester-core");
const DEFAULT_SOURCE = path.resolve(__dirname, "..", "..", "..", "vscode-extensions", "vscode-forester");
/** A tsc build of the package took a few seconds; a hung build must fail, not stall. */
const BUILD_TIMEOUT_MS = 120_000;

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

const main = (): void => {
  const args = process.argv.slice(2);
  const allowDirty = args.includes("--allow-dirty");
  const source = path.resolve(args.find((a) => !a.startsWith("--")) ?? process.env.FORESTER_CORE_SOURCE ?? DEFAULT_SOURCE);
  const pkgDir = path.join(source, "forester-core");
  if (!existsSync(path.join(pkgDir, "package.json"))) throw new Error(`no forester-core package in ${source}`);
  if (!allowDirty && git(source, ["status", "--porcelain", "--", "forester-core"]) !== "") {
    throw new Error(`forester-core has uncommitted changes in ${source}: commit them first, or pass --allow-dirty`);
  }
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- pnpm is the project's package manager, as for every recipe
  execFileSync("pnpm", ["--filter", "@forester/core", "run", "build"], { cwd: source, stdio: "inherit", timeout: BUILD_TIMEOUT_MS });

  const pkg = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8")) as { name: string; version: string; description: string; license: string };
  rmSync(VENDOR_DIR, { recursive: true, force: true });
  mkdirSync(VENDOR_DIR, { recursive: true });
  cpSync(path.join(pkgDir, "dist"), path.join(VENDOR_DIR, "dist"), { recursive: true });
  cpSync(path.join(pkgDir, "README.md"), path.join(VENDOR_DIR, "README.md"));
  const vendoredPkg = {
    name: pkg.name,
    version: pkg.version,
    private: true,
    description: pkg.description,
    license: pkg.license,
    main: "dist/index.js",
    types: "dist/index.d.ts",
  };
  writeFileSync(path.join(VENDOR_DIR, "package.json"), `${JSON.stringify(vendoredPkg, null, 2)}\n`);
  const commit = git(source, ["rev-parse", "HEAD"]);
  const manifest: Manifest = { commit, version: pkg.version, contentHash: contentHash(VENDOR_DIR), source: "forester-core/ in KaiErikNiermann/topos-vscode-forester" };
  writeFileSync(path.join(VENDOR_DIR, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`vendored ${pkg.name}@${pkg.version} from ${commit.slice(0, 7)} (${filesOf(VENDOR_DIR).length} files)\n`);
};

if (require.main === module) main();
