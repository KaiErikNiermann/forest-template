/**
 * Running a snippet through its backend, with the result cached by what produced it.
 *
 * The cache holds the backend's nodes, not HTML: building them is the slow part (a
 * type check), and drawing them is not, so a change to the renderer redraws every block
 * without checking any of them again.
 */

import { createHash } from "node:crypto";
import * as path from "node:path";
import type { BackendResult, TwoslashBackend } from "./backend";
import { unscaffold } from "./nodes";
import type { Registry } from "./registry";

export interface Analysis {
  readonly result: BackendResult;
  /** The backend did not run: the result was read from the cache. */
  readonly cached: boolean;
  readonly backendId: string;
}

/** The slice of the stage's file access the cache needs. */
export interface CacheFs {
  readonly read: (path: string) => Promise<Buffer>;
  readonly write: (path: string, data: string) => Promise<void>;
  readonly exists: (path: string) => Promise<boolean>;
  readonly mkdir: (path: string) => Promise<void>;
}

export interface AnalyserOptions {
  readonly registry: Registry;
  /** Absolute directory of the cache files, `<key>.json`. */
  readonly cacheDir: string;
  readonly fs: CacheFs;
  /** A backend that has not answered by then has failed. */
  readonly timeoutMs?: number;
}

/** Names what a cached result depends on: the snippet, the language, the backend and its scaffold. */
export const cacheKey = (backend: TwoslashBackend, lang: string, body: string): string =>
  createHash("sha256").update(JSON.stringify([lang, body, backend.id, backend.version, backend.scaffoldVersion])).digest("hex");

const isResult = (value: unknown): value is BackendResult => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v["code"] === "string" && Array.isArray(v["nodes"]) && Array.isArray(v["errors"]);
};

const withTimeout = async <T>(work: Promise<T>, ms: number, what: string): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new Error(`${what} did not answer within ${String(ms / 1000)} s`)); }, ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

const DEFAULT_TIMEOUT_MS = 60_000;

export type Analyser = (lang: string, body: string) => Promise<Analysis>;

export const createAnalyser = (opts: AnalyserOptions): Analyser => {
  const { registry, cacheDir, fs } = opts;
  // The same snippet twice on a page, or on two pages built together, is checked once.
  const inFlight = new Map<string, Promise<Analysis>>();

  const readCached = async (file: string): Promise<BackendResult | null> => {
    if (!(await fs.exists(file))) return null;
    try {
      const parsed: unknown = JSON.parse((await fs.read(file)).toString("utf-8"));
      return isResult(parsed) ? parsed : null;
    } catch {
      return null; // half-written or damaged: run again and replace it
    }
  };

  const compute = async (backend: TwoslashBackend, lang: string, body: string): Promise<Analysis> => {
    const file = path.join(cacheDir, `${cacheKey(backend, lang, body)}.json`);
    const hit = await readCached(file);
    if (hit !== null) return { result: hit, cached: true, backendId: backend.id };
    const scaffolded = backend.scaffold?.(body);
    const raw = await withTimeout(backend.run(scaffolded?.code ?? body, lang), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, `the ${backend.id} backend`);
    const result = scaffolded === undefined ? raw : unscaffold(scaffolded, body, raw);
    await fs.mkdir(cacheDir);
    await fs.write(file, JSON.stringify(result));
    return { result, cached: false, backendId: backend.id };
  };

  return (rawLang, body) => {
    const lang = rawLang.toLowerCase();
    const backend = registry.forLang(lang);
    if (backend === undefined) return Promise.reject(new Error(`no Twoslash backend handles the language "${lang}"`));
    const key = cacheKey(backend, lang, body);
    const existing = inFlight.get(key);
    if (existing !== undefined) return existing;
    const running = compute(backend, lang, body).finally(() => { inFlight.delete(key); });
    inFlight.set(key, running);
    return running;
  };
};
