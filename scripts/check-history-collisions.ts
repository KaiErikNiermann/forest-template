/**
 * check-history-collisions.ts — flag `.tree` files that share a VS Code
 * local-history bucket.
 *
 * VS Code stores local history under `~/.config/Code/User/History/<hash>/`,
 * where `<hash>` is `hash(uri).toString(16)` from `vs/base/common/hash` — a
 * 32-bit `h = h * 31 + charCode` digest with no collision handling on write
 * and no validation on read (microsoft/vscode#334832). Two files that collide
 * share one bucket, so the Timeline for either lists the other's saves and
 * "Restore Contents" overwrites the open file with the other's content. The
 * same digest keys hot-exit backups, where a collision drops one file's
 * unsaved changes.
 *
 * Forester ids walk into this repeatedly. The digest is base-31, so a pair
 * cancels exactly when one character rises by 1 (weight 31) and the next falls
 * by 31 (weight 1). In the uppercase base36 alphabet that is `O→0 … X→9`, so
 * `…N<c>` collides with `…(N+1)<c-31>` — ten pairs every time a character
 * rolls over, which is ~25% of ids allocated in sequence.
 *
 * Collisions between files in the SAME directory do not depend on where the
 * forest is checked out: a shared prefix and suffix apply the same transform
 * to both sides, so the cancellation survives. The baseline is therefore
 * portable.
 *
 * Usage:
 *   pnpm exec tsx scripts/check-history-collisions.ts            # check
 *   pnpm exec tsx scripts/check-history-collisions.ts --list     # print all pairs
 *   pnpm exec tsx scripts/check-history-collisions.ts --update-baseline
 */

import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TREES_DIR = resolve(process.cwd(), "trees");
const BASELINE_FILE = resolve(process.cwd(), "scripts/history-collisions-baseline.json");

/** `vs/base/common/hash`: numberHash(val, h) = ((h << 5) - h + val) | 0. */
const numberHash = (value: number, initial: number): number =>
   // `| 0` is int32 wraparound, not truncation — it is what makes the digest
   // 32-bit and so what makes collisions reachable. Math.trunc would not wrap
   // and would stop reproducing VS Code's bucket names.
   // eslint-disable-next-line unicorn/prefer-math-trunc
   (((initial << 5) - initial) + value) | 0;

/** `vs/base/common/hash`: stringHash(s, 0), seeded with 149417. */
const stringHash = (s: string): number => {
   let h = numberHash(149_417, 0);
   for (let i = 0; i < s.length; i++) {
      h = numberHash(s.charCodeAt(i), h);
   }
   return h;
};

/** The bucket name VS Code derives for a resource, as it renders it. */
export const historyBucket = (absolutePath: string): string =>
   stringHash(pathToFileURL(absolutePath).toString()).toString(16);

const treeFiles = (dir: string): string[] =>
   readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return treeFiles(full);
      return entry.isFile() && entry.name.endsWith(".tree") ? [full] : [];
   });

/** A colliding group, keyed by the pair's repo-relative paths, sorted. */
const collidingGroups = (files: readonly string[]): string[][] => {
   const buckets = new Map<string, string[]>();
   for (const file of files) {
      const key = historyBucket(file);
      const group = buckets.get(key);
      const rel = relative(process.cwd(), file);
      if (group) group.push(rel);
      else buckets.set(key, [rel]);
   }
   return [...buckets.values()]
      .filter((group) => group.length > 1)
      .map((group) => [...group].sort())
      .sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
};

const groupKey = (group: readonly string[]): string => group.join(" | ");

const readBaseline = (): Set<string> =>
   existsSync(BASELINE_FILE)
      ? new Set<string>(JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as string[])
      : new Set<string>();

const main = (): void => {
   const args = new Set(process.argv.slice(2));
   const groups = collidingGroups(treeFiles(TREES_DIR));
   const keys = groups.map(groupKey);

   if (args.has("--update-baseline")) {
      writeFileSync(BASELINE_FILE, `${JSON.stringify([...keys].sort(), null, 2)}\n`);
      console.log(`baseline updated: ${keys.length} known colliding group(s)`);
      return;
   }

   if (args.has("--list")) {
      for (const group of groups) console.log(`  ${groupKey(group)}`);
      console.log(`\n${groups.length} colliding group(s) among ${treeFiles(TREES_DIR).length} tree files.`);
      return;
   }

   const baseline = readBaseline();
   const added = keys.filter((key) => !baseline.has(key));
   const removed = [...baseline].filter((key) => !keys.includes(key));

   if (added.length > 0) {
      console.error(
         `${added.length} NEW local-history collision(s) — these tree files share a VS Code\n` +
         "history bucket, so Timeline > Restore on either will overwrite it with the other:\n",
      );
      for (const key of added) console.error(`  ${key}`);
      console.error(
         "\nAllocate a different address (forester new skips colliding ids), or, if this is\n" +
         "deliberate, record it with: pnpm exec tsx scripts/check-history-collisions.ts --update-baseline",
      );
      process.exitCode = 1;
      return;
   }

   if (removed.length > 0) {
      console.log(`${removed.length} baseline collision(s) resolved — refresh with --update-baseline.`);
   }
   console.log(`history collisions: ${keys.length} known, 0 new.`);
};

main();
