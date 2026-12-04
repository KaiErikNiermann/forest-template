/**
 * What every vendoring script here shares: a vendored package is a built copy of a
 * sibling repository's package under vendor/, committed, with a manifest naming the
 * commit it came from and a hash of what was copied. CI and forests made from the
 * template then need no other checkout, and a unit test (vendor.test.ts) checks every
 * hash, so a hand edit of a copy fails the gate. Used by vendor-forester.ts and
 * vendor-snap-guides.ts.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";

export const VENDOR = path.resolve(__dirname, "..", "vendor");
/** Each build took a few seconds; a hung build must fail, not stall. */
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

export const git = (cwd: string, args: readonly string[]): string =>
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- git on PATH, as for every other script here
  execFileSync("git", args, { cwd, encoding: "utf8", timeout: 30_000 }).trim();

/** Run a build command in `cwd`, its output shown, failing after the build timeout. */
export const run = (cwd: string, cmd: string, args: readonly string[]): void => {
  execFileSync(cmd, args, { cwd, stdio: "inherit", timeout: BUILD_TIMEOUT_MS });
};

/** Refuse to vendor from uncommitted sources: the manifest's commit must be what was built. */
export const requireCommitted = (source: string, paths: readonly string[], allowDirty: boolean): void => {
  if (!allowDirty && git(source, ["status", "--porcelain", "--", ...paths]) !== "") {
    throw new Error(`${paths.join(", ")} has uncommitted changes in ${source}: commit them first, or pass --allow-dirty`);
  }
};

/** The version in `source`'s committed package.json at `file` (not a bump still in its working tree). */
export const committedVersion = (source: string, file = "package.json"): string =>
  (JSON.parse(git(source, ["show", `HEAD:${file}`])) as { version: string }).version;

/** Empty `dir`, creating it. */
export const fresh = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
};

/** Write `dir`'s manifest from what is in it now. */
export const writeManifest = (dir: string, fields: Omit<Manifest, "contentHash">): void => {
  const manifest: Manifest = { ...fields, contentHash: contentHash(dir) };
  writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
};

/** The arguments every vendoring script takes: a source path (else `fallback`) and `--allow-dirty`. */
export const vendorArgs = (argv: readonly string[], envVar: string, fallback: string): { source: string; allowDirty: boolean } => ({
  source: path.resolve(argv.find((a) => !a.startsWith("--")) ?? process.env[envVar] ?? fallback),
  allowDirty: argv.includes("--allow-dirty"),
});
