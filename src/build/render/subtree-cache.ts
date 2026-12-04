/**
 * Rendered subtrees, reused (TASK-25.9). An edit to a tree that big pages
 * transclude re-renders each of those pages, and nearly all of each page is
 * subtrees that did not change. A subtree's HTML is a function of its XML and
 * of what the page-wide index answers about it (its anchor ids, its section
 * numbers, footnote and artifact sequence numbers...), plus a few context
 * fields, so it is kept by its XML and reused when the index gives the same
 * answers again.
 *
 * Every index lookup made while a subtree renders is recorded, with its
 * arguments and its answer written relative to the subtree (an object inside it
 * by its property path from the subtree's root). Reusing the HTML means asking
 * the current page's index the same questions about the same paths and getting
 * the same answers; any other answer, and the subtree renders afresh. A lookup
 * that reaches outside the subtree (a link to a section elsewhere on the page)
 * cannot be written relative to it, so such a subtree is not kept.
 *
 * Diagnostics a render reports (construct-option warnings) are kept with the
 * HTML and reported again on reuse, so a build reports the same whether or not
 * the cache answered.
 */
import { createHash } from "node:crypto";
import type { ElementContent } from "hast";
import { toHtml } from "hast-util-to-html";
import type { SigDiagnostic } from "@forester/core";
import type { FrTree } from "./ast";
import type { RenderContext, RenderIndex } from "./context";
import { HTML_OPTIONS } from "./serialize";

/** A digest of each parsed tree's XML (parse.ts notes it). */
const treeDigest = new WeakMap<FrTree, string>();

/** The digest of a tree's exact XML, as parse.ts notes it. */
export const digestOf = (xml: string): string => createHash("sha256").update(xml).digest("base64");

/** Note `tree`'s digest: the key its rendered HTML is kept under. */
export const noteDigest = (tree: FrTree, digest: string): void => { treeDigest.set(tree, digest); };

/** An index lookup as recorded: which, and its arguments and answer written relative to the subtree (JSON). */
interface Lookup {
  readonly fn: string;
  readonly args: unknown;
  readonly answer: unknown;
}

interface Variant {
  readonly lookups: readonly Lookup[];
  readonly diagnostics: readonly SigDiagnostic[];
  readonly html: string;
}

/** A subtree being rendered afresh: the lookups and diagnostics its HTML depends on. */
interface Recorder {
  readonly root: FrTree;
  readonly lookups: Lookup[];
  readonly diagnostics: SigDiagnostic[];
  paths: Map<object, string> | null;
  /** A lookup reached outside the subtree: not kept. */
  outside: boolean;
}

/** Thrown while writing a value that is not inside the subtree. */
class Outside extends Error {}

/** Every object in the subtree by its property path from the root (paths joined by "/"), the first path for one reached twice. */
const pathsOf = (root: FrTree): Map<object, string> => {
  const paths = new Map<object, string>();
  const walk = (value: unknown, path: string): void => {
    if (value === null || typeof value !== "object" || paths.has(value)) return;
    paths.set(value, path);
    for (const [k, v] of Object.entries(value)) walk(v, path === "" ? k : `${path}/${k}`);
  };
  walk(root, "");
  return paths;
};

const at = (root: FrTree, path: string): unknown => {
  let value: unknown = root;
  if (path === "") return value;
  for (const step of path.split("/")) value = value === null || typeof value !== "object" ? undefined : (value as Record<string, unknown>)[step];
  return value;
};

/** `value` written relative to the subtree: objects in it as {$p: path}; anything holding a tree outside it throws Outside. */
const relative = (value: unknown, paths: Map<object, string>): unknown => {
  if (value === undefined) return { $u: 1 };
  if (value === null || typeof value !== "object") return value;
  const path = paths.get(value);
  if (path !== undefined) return { $p: path };
  if (Array.isArray(value)) return value.map((v) => relative(v, paths));
  // A tree that is not the subtree's own: what is said about it depends on the rest of the page.
  if ((value as { type?: unknown }).type === "tree") throw new Outside("a tree outside the subtree");
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, relative(v, paths)]));
};

/** The live value a recorded argument names, in the subtree rooted at `root`. */
const resolve = (written: unknown, root: FrTree): unknown => {
  if (written === null || typeof written !== "object") return written;
  if (Array.isArray(written)) return written.map((w) => resolve(w, root));
  const w = written as Record<string, unknown>;
  if ("$u" in w) return undefined;
  if (typeof w["$p"] === "string") return at(root, w["$p"]);
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, resolve(v, root)]));
};

/** Whether a live answer is the recorded one, objects in the subtree compared by their place in it. */
const same = (written: unknown, live: unknown, root: FrTree): boolean => {
  if (written === null || typeof written !== "object") return written === live;
  if (Array.isArray(written)) return Array.isArray(live) && live.length === written.length && written.every((w, i) => same(w, live[i], root));
  const w = written as Record<string, unknown>;
  if ("$u" in w) return live === undefined;
  if (typeof w["$p"] === "string") return at(root, w["$p"]) === live;
  if (live === null || typeof live !== "object" || Array.isArray(live)) return false;
  const l = live as Record<string, unknown>;
  const keys = Object.keys(w);
  return keys.length === Object.keys(l).length && keys.every((k) => same(w[k], l[k], root));
};

// ---- the recording index ------------------------------------------------------

const recording: Recorder[] = [];

const record = (fn: string, args: readonly unknown[], answer: unknown): void => {
  for (const r of recording) {
    if (r.outside) continue;
    r.paths ??= pathsOf(r.root);
    try {
      r.lookups.push({ fn, args: relative(args, r.paths), answer: relative(answer, r.paths) });
    } catch (error) {
      if (!(error instanceof Outside)) throw error;
      r.outside = true;
    }
  }
};

type IndexFn = (...args: never[]) => unknown;
const URI_GET = "uriToTree.get";

/** `index` with every lookup recorded for the subtrees rendering at the time. */
export const recordingIndex = (index: RenderIndex): RenderIndex => {
  const wrapped: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(index)) {
    if (typeof value !== "function") continue;
    const fn = value as (...args: unknown[]) => unknown;
    wrapped[name] = (...args: unknown[]): unknown => {
      const answer = fn(...args);
      if (recording.length > 0) record(name, args, answer);
      return answer;
    };
  }
  const uris = index.uriToTree;
  wrapped["uriToTree"] = new Proxy(uris, {
    get: (target, prop) => {
      if (prop === "get") {
        return (uri: string): FrTree | undefined => {
          const tree = target.get(uri);
          if (recording.length > 0) record(URI_GET, [uri], tree);
          return tree;
        };
      }
      const v: unknown = Reflect.get(target, prop, target);
      return typeof v === "function" ? (v as IndexFn).bind(target) : v;
    },
  });
  return wrapped as unknown as RenderIndex;
};

/** `report` with what is reported also kept for the subtrees rendering at the time. */
export const recordingDiagnostics = (report: ((d: SigDiagnostic) => void) | undefined): (d: SigDiagnostic) => void => (d) => {
  for (const r of recording) r.diagnostics.push(d);
  report?.(d);
};

/** Ask `index` a recorded lookup again, about the subtree rooted at `root`: whether it answers the same. */
const answersSame = (index: RenderIndex, lookup: Lookup, root: FrTree): boolean => {
  const args = resolve(lookup.args, root) as unknown[];
  const live = lookup.fn === URI_GET
    ? index.uriToTree.get(args[0] as string)
    : (index[lookup.fn as keyof RenderIndex] as unknown as (...a: unknown[]) => unknown)(...args);
  return same(lookup.answer, live, root);
};

// ---- the cache ----------------------------------------------------------------

/**
 * HTML kept, in UTF-16 code units, across all keys: past it the least recently
 * used keys go. Sized to hold what an edit to a widely transcluded tree
 * re-renders: the 32 pages showing 0007 kept about 200M units on 2026-11-30, and
 * at 64M an in-order pass over them evicted each page before it came round again
 * and nothing was reused. The process holds roughly 1-2 bytes per unit.
 */
let budget = 256 * 1024 * 1024;
/** Variants kept per subtree (one per page placement, roughly): past it the oldest goes. */
const VARIANTS = 8;

const cache = new Map<string, Variant[]>();
let held = 0;
let enabled = true;

/** Turn the cache off (tests comparing against fresh renders), or back on; turning it off empties it. */
export const useSubtreeCache = (on: boolean): void => {
  enabled = on;
  if (!on) { cache.clear(); held = 0; }
};

/** Set how much HTML is kept, in UTF-16 code units. */
export const setSubtreeCacheBudget = (units: number): void => { budget = units; };

/** Hits and misses since the process started, for the build's timing breakdown. */
export const subtreeCacheStats = { hits: 0, misses: 0, kept: 0, outside: 0, stale: 0, held: 0 };

const keep = (key: string, variant: Variant): void => {
  const variants = cache.get(key) ?? [];
  variants.unshift(variant);
  held += variant.html.length;
  for (const old of variants.splice(VARIANTS)) held -= old.html.length;
  cache.delete(key);
  cache.set(key, variants);
  for (const [k, vs] of cache) {
    if (held <= budget || k === key) break;
    for (const v of vs) held -= v.html.length;
    cache.delete(k);
  }
};

/** What besides the subtree's XML its HTML depends on: the context fields the render reads. */
const contextKey = (ctx: RenderContext): string => `${ctx.baseUrl}\u0000${String(ctx.inBackmatter)}\u0000${ctx.embedFlags === undefined ? "" : flagsKey(ctx.embedFlags)}`;
const flagsKeys = new WeakMap<object, string>();
const flagsKey = (flags: object): string => {
  let k = flagsKeys.get(flags);
  if (k === undefined) { k = JSON.stringify(flags); flagsKeys.set(flags, k); }
  return k;
};

/**
 * `tree` rendered by `render`, or its HTML from an earlier render whose index
 * lookups answer the same on this page. `ctx.index` must be a recordingIndex
 * and `ctx.onSigDiagnostic` recordingDiagnostics, so lookups and diagnostics
 * reach the subtrees around this one.
 */
export const cachedSection = (tree: FrTree, ctx: RenderContext, render: (tree: FrTree, ctx: RenderContext) => ElementContent[]): ElementContent[] => {
  // Only trees with an address of their own: the transcluded ones, which repeat across pages.
  const digest = enabled && tree.frontmatter.uri !== undefined ? treeDigest.get(tree) : undefined;
  if (digest === undefined) return render(tree, ctx);
  const key = `${digest}\u0000${contextKey(ctx)}`;
  const variants = cache.get(key);
  if (variants !== undefined) {
    for (const v of variants) {
      if (!v.lookups.every((l) => answersSame(ctx.index, l, tree))) { subtreeCacheStats.stale += 1; continue; }
      subtreeCacheStats.hits += 1;
      for (const d of v.diagnostics) ctx.onSigDiagnostic?.(d);
      return [{ type: "raw", value: v.html } as unknown as ElementContent];
    }
  }
  subtreeCacheStats.misses += 1;
  const recorder: Recorder = { root: tree, lookups: [], diagnostics: [], paths: null, outside: false };
  recording.push(recorder);
  let out: ElementContent[];
  try {
    out = render(tree, ctx);
  } finally {
    recording.pop();
  }
  if (recorder.outside) { subtreeCacheStats.outside += 1; return out; }
  const html = toHtml({ type: "root", children: out }, HTML_OPTIONS);
  keep(key, { lookups: recorder.lookups, diagnostics: recorder.diagnostics, html });
  subtreeCacheStats.kept += 1;
  subtreeCacheStats.held = held;
  return [{ type: "raw", value: html } as unknown as ElementContent];
};
