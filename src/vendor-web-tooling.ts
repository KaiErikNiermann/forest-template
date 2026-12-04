/**
 * Vendor a package from the sibling web-tooling repositories (not published to a
 * registry) into vendor/<name>: its built dist/, a package.json (name, exports and
 * peer dependencies, which resolve from this forest's node_modules), its licence when
 * it has one, any extra files its exports name, and a manifest. Each is linked as
 * `link:vendor/<name>`, so a clean clone installs without the sibling checkout.
 *
 *   tsx src/vendor-web-tooling.ts <snap-guides|page-replay> [path/to/source] [--allow-dirty]
 *
 * The source defaults to the package's environment variable, else ../../web-tooling/<name>.
 */
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { committedVersion, fresh, git, requireCommitted, run, vendorArgs, VENDOR, writeManifest } from "./vendoring";

interface WebToolingPackage {
  /** The environment variable that names another source checkout. */
  readonly sourceEnv: string;
  /** Files outside dist/ that its exports point at, copied as they are. */
  readonly extra: readonly string[];
}

const PACKAGES: Readonly<Record<string, WebToolingPackage>> = {
  // The flow board's node snapping.
  "snap-guides": { sourceEnv: "SNAP_GUIDES_SOURCE", extra: [] },
  // The dev panel's perf HUD and session recorder (TASK-44); its exports name the HUD's stylesheet in src/.
  "page-replay": { sourceEnv: "PAGE_REPLAY_SOURCE", extra: ["src/perf-hud/perf-hud.css"] },
};

/** Where each is vendored, for the check that every copy is what this script wrote (src/__tests__/vendor.test.ts). */
export const WEB_TOOLING_DIRS: readonly string[] = Object.keys(PACKAGES).map((name) => path.join(VENDOR, name));

const vendor = (name: string, spec: WebToolingPackage, args: readonly string[]): void => {
  const fallback = path.resolve(__dirname, "..", "..", "..", "web-tooling", name);
  const { source, allowDirty } = vendorArgs([...args], spec.sourceEnv, fallback);
  if (!existsSync(path.join(source, "package.json"))) throw new Error(`no ${name} package in ${source}`);
  requireCommitted(source, ["src", "package.json"], allowDirty);
  run(source, "pnpm", ["run", "build"]);
  const pkg = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8")) as Record<string, unknown>;
  const dir = path.join(VENDOR, name);
  fresh(dir);
  cpSync(path.join(source, "dist"), path.join(dir, "dist"), {
    recursive: true,
    filter: (p) => !/\.test\.[jt]s$/.test(p), // the package's own "files" leaves tests out
  });
  for (const file of [...spec.extra, "LICENSE"]) {
    if (existsSync(path.join(source, file))) cpSync(path.join(source, file), path.join(dir, file));
    else if (file !== "LICENSE") throw new Error(`${name} has no ${file}, which its exports name`);
  }
  const vendored = { name: pkg["name"], version: committedVersion(source), private: true, type: pkg["type"], license: pkg["license"], exports: pkg["exports"], peerDependencies: pkg["peerDependencies"] };
  writeFileSync(path.join(dir, "package.json"), `${JSON.stringify(vendored, null, 2)}\n`);
  const commit = git(source, ["rev-parse", "HEAD"]);
  writeManifest(dir, { commit, version: vendored.version, source: `web-tooling/${name} (KaiErikNiermann)` });
  process.stdout.write(`vendored ${String(pkg["name"])}@${vendored.version} from ${commit.slice(0, 7)}\n`);
};

const main = (): void => {
  const [name, ...rest] = process.argv.slice(2);
  const spec = name === undefined ? undefined : PACKAGES[name];
  if (name === undefined || spec === undefined) throw new Error(`usage: vendor-web-tooling.ts <${Object.keys(PACKAGES).join("|")}> [source] [--allow-dirty]`);
  vendor(name, spec, rest);
};

if (require.main === module) main();
