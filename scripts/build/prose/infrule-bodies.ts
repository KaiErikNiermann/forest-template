/**
 * Finding the bodies of a macro such as `\infrule{…}` or `\grammar{…}` in a
 * forest's trees, shared by the checkers (scripts/check-infrules.ts,
 * scripts/check-grammars.ts) and the symbol arena (scripts/symbol-arena/), so
 * all read the same set of bodies.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

/** Every `.tree` file under `dir`, recursively. */
export const treeFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const entry = path.join(dir, name);
  return statSync(entry).isDirectory() ? treeFiles(entry) : (entry.endsWith(".tree") ? [entry] : []);
});

/** The body of each `\name{…}` call in `src` (brace-matched, escapes skipped), with where the call starts. */
export const macroBodies = (src: string, name: string): { at: number; body: string }[] => {
  const out: { at: number; body: string }[] = [];
  for (const m of src.matchAll(/\\([A-Za-z]+)\s*\{/g)) {
    if (m[1] !== name) continue;
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < src.length && depth > 0; i += 1) {
      if (src[i] === "\\") { i += 1; continue; }
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") depth -= 1;
    }
    out.push({ at: m.index, body: src.slice(m.index + m[0].length, i - 1) });
  }
  return out;
};

/** The body of each `\infrule{…}` call in `src`, with where the call starts. */
export const infruleBodies = (src: string): { at: number; body: string }[] => macroBodies(src, "infrule");

/**
 * Parse every `\name{…}` body under `root` (base-macros.tree, which defines
 * the macros, skipped) and print how many parse and why not for the rest.
 */
export const reportBodies = (
  root: string,
  name: string,
  parse: (body: string) => { readonly ok: boolean; readonly reason?: string },
  summary: string,
): void => {
  let ok = 0;
  const failed: string[] = [];
  for (const file of treeFiles(root)) {
    if (file.endsWith("base-macros.tree")) continue;
    const src = readFileSync(file, "utf8");
    for (const { at, body } of macroBodies(src, name)) {
      const result = parse(body);
      if (result.ok) ok += 1;
      else failed.push(`${file}:${src.slice(0, at).split("\n").length}: ${result.reason ?? "?"}`);
    }
  }
  console.log(`${ok} of ${ok + failed.length} ${summary}`);
  for (const f of failed) console.log(`  ${f}`);
};
