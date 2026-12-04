/*
 * The AST editor's tree for each file a page draws from (/__dev/ast.json,
 * src/build/prose/view.ts), fetched when an editor first needs it, and
 * the lookups between it and the page's data-src spans. Shared by the block
 * mover (blocks.ts) and the text editor (text.ts).
 */

import { CONTENT_SWAPPED } from "../events";
import type { ViewFile, ViewNode } from "../../build/prose/view";

export const headers = (json = false): Record<string, string> => ({
  "X-Forester-Dev-Token": window.__devToken ?? "",
  ...(json ? { "Content-Type": "application/json" } : {}),
});

export type DevAnswer = { readonly ok: true; readonly body: Record<string, unknown> } | { readonly ok: false; readonly reason: string };

/**
 * POST `body` as JSON to `/__dev/<route>` for a file (by path) or a tree (by
 * address); the answer's JSON, or why it failed. Never throws.
 */
export const postDev = async (route: string, where: { readonly file: string } | { readonly tree: string }, body: unknown): Promise<DevAnswer> => {
  const query = "file" in where ? `file=${encodeURIComponent(where.file)}` : `tree=${encodeURIComponent(where.tree)}`;
  try {
    const response = await fetch(`/__dev/${route}?${query}`, {
      method: "POST", headers: headers(true), body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    // The editor answers in JSON, the dev server's guard in plain text.
    let parsed: Record<string, unknown> | null = null;
    try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { /* plain text */ }
    if (!response.ok) {
      const reason = typeof parsed?.["reason"] === "string" ? parsed["reason"] : text.trim();
      return { ok: false, reason: reason || `refused (${response.status})` };
    }
    return { ok: true, body: parsed ?? {} };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
};

const views = new Map<string, Promise<ViewFile | null>>();
// The page was rebuilt in place: its spans are the new file's.
window.addEventListener(CONTENT_SWAPPED, () => { views.clear(); });

/** Drop a file's cached tree after a write to it: its byte ranges no longer match the page's shifted spans. */
export const forgetView = (file: string): void => {
  views.delete(file);
};

/** Take `view` as the file's tree (a write's answer carries it), so the next lookup needs no fetch. */
export const setView = (file: string, view: ViewFile): void => {
  views.set(file, Promise.resolve(view));
};

export const viewOf = (file: string): Promise<ViewFile | null> => {
  let view = views.get(file);
  if (view === undefined) {
    view = fetch(`/__dev/ast.json?file=${encodeURIComponent(file)}`, { headers: headers(), signal: AbortSignal.timeout(15_000) })
      .then((r) => {
        if (r.ok) return r.json() as Promise<ViewFile>;
        console.warn(`the tree of ${file} could not be loaded: HTTP ${r.status}`);
        return null;
      })
      .catch((error: unknown) => {
        console.warn(`the tree of ${file} could not be loaded`, error);
        return null;
      })
      .then((v) => {
        // A failure is not kept: the next lookup tries again.
        if (v === null) views.delete(file);
        return v;
      });
    views.set(file, view);
  }
  return view;
};

/** Every node of `view` keyed by its byte range, outermost first where nodes share one. */
const byBytes = new WeakMap<ViewFile, Map<string, ViewNode[]>>();

/**
 * The node of `view` whose bytes are exactly `start`-`end`: the innermost, unless `outermost`. Nodes share a
 * range only where a run of loose inline content is one node (a "#loose" holding a lone \strong, TASK-52).
 */
export const nodeAt = (view: ViewFile, start: number, end: number, outermost = false): ViewNode | undefined => {
  let index = byBytes.get(view);
  if (index === undefined) {
    const built = new Map<string, ViewNode[]>();
    const add = (n: ViewNode): void => {
      const key = `${String(n.bytes.start)}-${String(n.bytes.end)}`;
      built.set(key, [...(built.get(key) ?? []), n]);
      for (const c of n.children) add(c);
    };
    add(view.root);
    byBytes.set(view, built);
    index = built;
  }
  const nodes = index.get(`${String(start)}-${String(end)}`);
  return outermost ? nodes?.[0] : nodes?.at(-1);
};

/** The page's paragraph for a run of loose inline content (render/loose.ts). */
export const LOOSE_PARAGRAPH = "p.loose";

/** The node element `el` (at `span`) draws: a loose run's paragraph is its "#loose" node, any other element the innermost. */
export const nodeOf = (view: ViewFile, el: Element, span: { readonly start: number; readonly end: number }): ViewNode | undefined =>
  nodeAt(view, span.start, span.end, el.matches(LOOSE_PARAGRAPH));

export const findById = (view: ViewFile, id: string): ViewNode | undefined => {
  let node: ViewNode | undefined = view.root;
  for (const step of id.split(".").slice(1)) node = node?.children[Number(step)];
  return node;
};

/** The element a node produced: one whose span is exactly the node's bytes. */
export const elementOf = (file: string, node: ViewNode): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-src="${CSS.escape(`${file}:${node.bytes.start}-${node.bytes.end}`)}"]`);

// ---- an element to pick up again after a reload

/** A remembered element older than this is from a write whose rebuild never came; it is dropped. */
const REMEMBER_MS = 120_000;

/**
 * Remember node `id` of `file` under `key`, to pick its element up again on
 * the page the coming rebuild reloads (an inserted item to type into, a
 * lifted block to keep lifted).
 */
export const rememberAcrossReload = (key: string, file: string, id: string): void => {
  sessionStorage.setItem(key, JSON.stringify({ file, id, at: Date.now() }));
};

/** The element remembered under `key`, with its file's view and node, once; null when there is none or it went stale. */
export const takeRemembered = async (key: string): Promise<{ readonly el: HTMLElement; readonly file: string; readonly view: ViewFile; readonly node: ViewNode } | null> => {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return null;
  const kept = JSON.parse(raw) as { file?: unknown; id?: unknown; at?: unknown };
  if (typeof kept.file !== "string" || typeof kept.id !== "string" || typeof kept.at !== "number" || Date.now() - kept.at > REMEMBER_MS) {
    sessionStorage.removeItem(key);
    return null;
  }
  const view = await viewOf(kept.file);
  const node = view === null ? undefined : findById(view, kept.id);
  const el = node === undefined ? null : elementOf(kept.file, node);
  // Not on this page yet (a swap from a rebuild that came before the write's own): kept for the next one.
  if (el === null || view === null || node === undefined) return null;
  // Taken only if nothing else took it meanwhile (two swaps in a row both looking).
  if (sessionStorage.getItem(key) !== raw) return null;
  sessionStorage.removeItem(key);
  return { el, file: kept.file, view, node };
};
