/**
 * Every literal formula (`#{…}` and `##{…}`) in the forest's trees, as TeX
 * bodies. Read-only: used by the MathLive respelling probe and by tests that
 * need realistic formulas.
 */
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { matchBrace } from "@forester/core";
import { parseMathSource } from "../build/source-span";

/** The bodies of the literal formulas in one tree's source, in order. */
export const formulasOf = (source: string): readonly string[] => {
  const out: string[] = [];
  let from = 0;
  for (let at = source.indexOf("#{", from); at !== -1; at = source.indexOf("#{", from)) {
    const close = matchBrace(source, at + 1);
    from = close === null ? at + 1 : close + 1;
    if (close === null) continue;
    const open = source[at - 1] === "#" ? at - 1 : at;
    const math = parseMathSource(source.slice(open, close + 1));
    if (math !== null && math.body !== "") out.push(math.body);
  }
  return out;
};

/** The distinct formula bodies of every `*.tree` directly in `treesDir` (sorted by file name, so the order is stable). */
export const forestFormulas = (treesDir: string): readonly string[] => {
  const seen = new Set<string>();
  for (const name of readdirSync(treesDir).filter((n) => n.endsWith(".tree")).sort()) {
    for (const body of formulasOf(readFileSync(path.join(treesDir, name), "utf8"))) seen.add(body);
  }
  return [...seen];
};
