/**
 * The TypeScript backend: twoslash, in process. Its upstream is robust (it is the
 * reference implementation of the protocol), so the build depends on it and vendors nothing.
 *
 * Type errors in a snippet are not failures: they come back as error nodes, which the
 * renderer draws as error lines, so a block can show an error on purpose.
 */

import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { createTwoslasher } from "twoslash";
import type { BackendResult, TwoslashBackend } from "./backend";

/** A package's version from its package.json, found by walking up from where its entry point resolves (`exports` hides the file itself). */
const versionOf = (name: string): string => {
  for (let dir = path.dirname(require.resolve(name)); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const file = path.join(dir, "package.json");
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, "utf-8")) as { name?: string; version?: string };
    if (pkg.name === name && pkg.version !== undefined) return pkg.version;
  }
  throw new Error(`cannot find the version of ${name}`);
};

/** TypeScript's `ModuleResolutionKind.Bundler`, as @shikijs/twoslash's own transformer sets it. */
const BUNDLER = 100;

/** The languages a block can name for this backend, and the file extension twoslash is told. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  ts: "ts",
  typescript: "ts",
  tsx: "tsx",
  js: "js",
  javascript: "js",
  jsx: "jsx",
};

export const typescriptBackend = (): TwoslashBackend => {
  // One instance: it caches the compiler environment per option set, which is most of the time of a snippet.
  const twoslasher = createTwoslasher({
    compilerOptions: { moduleResolution: BUNDLER },
    handbookOptions: { noErrorValidation: true },
  });
  return {
    id: "typescript",
    version: `typescript ${versionOf("typescript")}, twoslash ${versionOf("twoslash")}`,
    scaffoldVersion: "none",
    langs: Object.keys(EXTENSIONS),
    run: (code, lang): Promise<BackendResult> => {
      try {
        const result = twoslasher(code, EXTENSIONS[lang] ?? "ts", { customTags: ["annotate", "log", "warn", "error"] });
        return Promise.resolve({
          code: result.code,
          nodes: result.nodes,
          errors: result.errors.map((e) => `TS${String(e.code)} at ${String(e.line + 1)}:${String(e.character + 1)}: ${e.text}`),
        });
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },
  };
};
