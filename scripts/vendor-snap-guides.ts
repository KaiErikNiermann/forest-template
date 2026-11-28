/**
 * Vendor @appulsauce/snap-guides (the flow board's node snapping, from the sibling
 * web-tooling/snap-guides repository; not published to a registry) into
 * vendor/snap-guides: its built dist/, package.json (exports and peer dependencies,
 * which resolve from this forest's node_modules) and licence, with a manifest. Linked
 * as `link:vendor/snap-guides`, so a clean clone installs without the sibling checkout.
 *
 *   tsx scripts/vendor-snap-guides.ts [path/to/snap-guides] [--allow-dirty]
 *
 * The source defaults to SNAP_GUIDES_SOURCE, else ../../web-tooling/snap-guides.
 */
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { committedVersion, fresh, git, requireCommitted, run, vendorArgs, VENDOR, writeManifest } from "./vendoring";

export const SNAP_GUIDES_DIR = path.join(VENDOR, "snap-guides");
const DEFAULT_SOURCE = path.resolve(__dirname, "..", "..", "..", "web-tooling", "snap-guides");

const main = (): void => {
  const { source, allowDirty } = vendorArgs(process.argv.slice(2), "SNAP_GUIDES_SOURCE", DEFAULT_SOURCE);
  if (!existsSync(path.join(source, "package.json"))) throw new Error(`no snap-guides package in ${source}`);
  requireCommitted(source, ["src", "package.json"], allowDirty);
  run(source, "pnpm", ["run", "build"]);
  const pkg = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8")) as Record<string, unknown>;
  fresh(SNAP_GUIDES_DIR);
  cpSync(path.join(source, "dist"), path.join(SNAP_GUIDES_DIR, "dist"), {
    recursive: true,
    filter: (p) => !/\.test\.[jt]s$/.test(p), // the package's own "files" leaves tests out
  });
  cpSync(path.join(source, "LICENSE"), path.join(SNAP_GUIDES_DIR, "LICENSE"));
  const vendored = { name: pkg["name"], version: committedVersion(source), private: true, type: pkg["type"], license: pkg["license"], exports: pkg["exports"], peerDependencies: pkg["peerDependencies"] };
  writeFileSync(path.join(SNAP_GUIDES_DIR, "package.json"), `${JSON.stringify(vendored, null, 2)}\n`);
  const commit = git(source, ["rev-parse", "HEAD"]);
  writeManifest(SNAP_GUIDES_DIR, { commit, version: vendored.version, source: "web-tooling/snap-guides (KaiErikNiermann)" });
  process.stdout.write(`vendored ${String(pkg["name"])}@${vendored.version} from ${commit.slice(0, 7)}\n`);
};

if (require.main === module) main();
