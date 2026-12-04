/**
 * Test helpers for parsing sources with the real compiler, as the dev server's
 * AST routes do (`forester query syntax`). Not a test file itself.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { AstNode } from "../prose/ast";
import { fromSyntax, type SyntaxFile } from "../prose/from-syntax";
import type { Schema } from "../prose/schema";

/** Whether forester is on PATH; tests that need it skip without it. */
export const hasForester = ((): boolean => {
  try {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- forester is expected on PATH, as for the build
    execFileSync("forester", ["--version"], { stdio: "ignore", timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
})();

/** forester's parse of each source, written to a throwaway directory under `.scratch/<scratch>/`. */
export const foresterSyntax = (sources: readonly string[], scratch: string): SyntaxFile[] => {
  const base = path.join(".scratch", scratch);
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(path.join(base, "run-"));
  try {
    const files = sources.map((src, i) => {
      const file = path.join(dir, `t${i}.tree`);
      writeFileSync(file, src);
      return file;
    });
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- as above
    const out = execFileSync("forester", ["query", "syntax", ...files], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
    return JSON.parse(out) as SyntaxFile[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Each source parsed by forester and read through `schema`; throws when forester refuses one. */
export const parseWithForester = (schema: Schema, sources: readonly string[], scratch: string): AstNode[] =>
  foresterSyntax(sources, scratch).map((entry, i) => {
    if (!entry.ok) throw new Error(`forester could not parse source ${i}: ${entry.error}`);
    return fromSyntax(schema, entry.code, sources[i]!);
  });
