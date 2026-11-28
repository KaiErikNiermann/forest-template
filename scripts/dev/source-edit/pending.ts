/*
 * Edits shown at once and written in the background (TASK-1.9; design and
 * sources: research/optimistic-writeback-research-2026-11-27.md).
 *
 * Per tree file the page keeps the view the server last sent (the base, whose
 * digest is the version every write names) and a local tree that pending
 * block moves have rearranged (local-tree.ts). A move is applied to the page
 * at once; the write waits for a quiet moment (QUIET_MS), the block being put
 * down, or the page being left, so a burst of steps of one block is one write
 * and one rebuild. Writes to a file run one at a time, in order. A write's
 * answer carries the new view: the page's spans are remapped to it, so the
 * next edit works without waiting for the rebuild, and the rebuild's reload
 * waits while anything is pending (registerBusy).
 *
 * A write refused because the file changed elsewhere (stale digest) keeps the
 * edit on the page and says so, with three ways on: compare (a diff of what
 * keeping it would write), keep it (the move re-planned on the new file, by
 * the moved block's and its neighbours' text), or take the file (reload).
 */

import type { ViewFile } from "../../build/prose/view";
import { addStyles, errorBox, onContentSwapped, registerBusy } from "./core";
import { shiftable, withFlip } from "./flip";
import {
  anchorInBase, anchorNow, anchorOf, indexOf, localTree, moveLocal, pairTrees, remapRange, sameAnchor,
  type Anchor, type IndexTarget, type LocalTree, type Pairing,
} from "./local-tree";
import { elementOf, findById, headers, setView, viewOf } from "./views";

/** How long after the last step a move is written. */
export const QUIET_MS = 600;
/** Sent on document after a write to `file` landed and its spans were remapped (detail: the file). */
export const LANDED_EVENT = "dev-edit-landed";
/** Sent on document when `file`'s page is stale until the rebuild reloads it (detail: the file): editors there let go. */
export const STALE_PAGE_EVENT = "dev-edit-stale-page";

interface FileState {
  readonly file: string;
  base: ViewFile;
  tree: LocalTree;
  /** The node with a pending move (one at a time), in the base's ids. */
  node: string | null;
  /** The places each node may go in this base (the server's, plus its own), by node id. */
  readonly places: Map<string, Promise<readonly IndexTarget[] | string>>;
  timer: number;
  /** The writes to this file, one after another. */
  chain: Promise<void>;
  writing: boolean;
  /** A write refused as stale: the edit stays on the page until it is kept or dropped. */
  conflict: { readonly box: HTMLElement } | null;
}

const states = new Map<string, Promise<FileState | null>>();

const stateFor = (file: string): Promise<FileState | null> => {
  let state = states.get(file);
  if (state === undefined) {
    state = viewOf(file).then((base) => base === null ? null : {
      file, base, tree: localTree(base), node: null, places: new Map(), timer: 0, chain: Promise.resolve(), writing: false, conflict: null,
    });
    void state.then((s) => { if (s === null) states.delete(file); });
    states.set(file, state);
  }
  return state;
};

const pendingFiles = new Set<string>();
// The page was rebuilt in place (only when nothing was pending): start from the new file.
onContentSwapped(() => { states.clear(); pendingFiles.clear(); });

/**
 * The reload a rebuild sends must draw this page's writes, or the page would
 * flash back to the file as it was (a build from before the write finishing
 * after it). So after a write is sent the reload waits for a build that
 * started after the send to finish. A build that started between the send and
 * the server's write would release it early: rare, and it costs one reload of
 * the old file before the right one.
 */
let awaiting: { readonly since: number; started: boolean } | null = null;
const sent = (): void => { awaiting = { since: performance.now(), started: false }; };
const notWritten = (): void => { awaiting = null; };
window.addEventListener("forester:build", (event) => {
  const type = (event as CustomEvent<{ type?: string }>).detail.type;
  if (awaiting === null) return;
  if (type === "build_start") awaiting.started = true;
  else if (type === "build_done" && awaiting.started) awaiting = null;
});

registerBusy(() => pendingFiles.size > 0 || awaiting !== null);
const markPending = (s: FileState): void => {
  if (s.node !== null || s.writing || s.conflict !== null) pendingFiles.add(s.file);
  else pendingFiles.delete(s.file);
};

// ---- the page side of a local move

/** Put `nodeId`'s element where the local tree has it now; false when the page cannot show that place. */
const placeOnPage = (s: FileState, nodeId: string): boolean => {
  const node = s.tree.byId.get(nodeId);
  const parent = node?.parent;
  const el = node === undefined ? null : elementOf(s.file, node.base);
  if (node === undefined || parent === null || parent === undefined || el === null) return false;
  const at = parent.children.indexOf(node);
  const next = parent.children[at + 1];
  const prev = at > 0 ? parent.children[at - 1] : undefined;
  const nextEl = next === undefined ? null : elementOf(s.file, next.base);
  const prevEl = prev === undefined ? null : elementOf(s.file, prev.base);
  const neighbour = nextEl ?? prevEl;
  // An otherwise empty container (or neighbours the page does not draw):
  // where the node would go on the page is not known before the rebuild.
  if (neighbour === null) return false;
  withFlip(shiftable(el.parentElement, neighbour.parentElement), () => {
    if (nextEl === null) neighbour.after(el);
    else nextEl.before(el);
  });
  return true;
};

/** The places `nodeId` may go in the current base, its own among them, in the server's index form. */
export const placesFor = async (file: string, nodeId: string): Promise<readonly IndexTarget[] | string> => {
  const s = await stateFor(file);
  if (s === null) return "this tree's structure could not be loaded";
  let places = s.places.get(nodeId);
  if (places === undefined) {
    places = fetchPlaces(s, nodeId);
    s.places.set(nodeId, places);
    void places.then((p) => { if (typeof p === "string") s.places.delete(nodeId); });
  }
  return places;
};

const fetchPlaces = async (s: FileState, nodeId: string): Promise<readonly IndexTarget[] | string> => {
  try {
    const response = await fetch(`/__dev/ast-targets?file=${encodeURIComponent(s.file)}`, {
      method: "POST", headers: headers(true), body: JSON.stringify({ digest: s.base.digest, id: nodeId }), signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) return reasonIn(text, response.status);
    const targets = (JSON.parse(text) as { targets?: IndexTarget[] }).targets ?? [];
    // The server leaves out the node's own place (a move there changes nothing);
    // once it has moved locally, going back there is a step like any other.
    const home = homeOf(s.base, nodeId);
    return home === null ? targets : [...targets, home];
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

const homeOf = (base: ViewFile, nodeId: string): IndexTarget | null => {
  const anchor = anchorInBase(base, nodeId);
  return anchor === null ? null : indexOf(base, anchor);
};

const reasonIn = (text: string, status: number): string => {
  let reason = text.trim();
  try { reason = (JSON.parse(text) as { reason?: string }).reason ?? reason; } catch { /* the guard answers in plain text */ }
  return reason || `refused (${status})`;
};

/**
 * Get `file` ready for a move of `nodeId`: a pending move of another node is
 * written first (two nodes' moves are not merged into one write). The state's
 * base after that is what the move's places are counted in.
 */
export const prepareMove = async (file: string, nodeId: string): Promise<{ readonly base: ViewFile; readonly tree: LocalTree } | string> => {
  let s = await stateFor(file);
  if (s === null) return "this tree's structure could not be loaded";
  if (s.conflict !== null) return "this tree has an edit the file no longer matches; settle that first";
  if (s.node !== null && s.node !== nodeId) await flush(file);
  await s.chain;
  s = await stateFor(file);
  return s === null ? "this tree's structure could not be loaded" : { base: s.base, tree: s.tree };
};

/**
 * Move `nodeId` to `target` (an index into the current base) on the page now,
 * and write it after a quiet moment. Returns why not when the page cannot
 * show the place (then nothing changed).
 */
export const stageMove = async (file: string, nodeId: string, target: IndexTarget, opts: { readonly hold?: boolean } = {}): Promise<true | string> => {
  const s = await stateFor(file);
  if (s === null) return "this tree's structure could not be loaded";
  if (s.node !== null && s.node !== nodeId) return "another block's move is still being written";
  const anchor = anchorOf(s.base, nodeId, target);
  const was = anchorNow(s.tree, nodeId);
  if (anchor === null || was === null) return "that place is not in this tree";
  if (sameAnchor(anchor, was)) return true;
  if (!moveLocal(s.tree, nodeId, anchor)) return "that place is not allowed";
  if (!placeOnPage(s, nodeId)) {
    moveLocal(s.tree, nodeId, was);
    return "the page cannot show that place before the rebuild";
  }
  s.node = sameAnchor(anchorNow(s.tree, nodeId), anchorInBase(s.base, nodeId)) ? null : nodeId;
  markPending(s);
  window.clearTimeout(s.timer);
  // Held (a drag's preview): written when the block is put down (flush), not after a pause.
  if (s.node !== null && opts.hold !== true) s.timer = window.setTimeout(() => { void flush(file); }, QUIET_MS);
  return true;
};

/** Write `file`'s pending move now (the block was put down, the page is being left); resolves when written. */
export const flush = async (file: string): Promise<void> => {
  const s = await stateFor(file);
  if (s === null) return;
  window.clearTimeout(s.timer);
  s.chain = s.chain.then(() => writeMove(s));
  await s.chain;
};

/** Every file's pending writes, settled; for an editor that reads the file next. */
export const settled = async (file: string): Promise<void> => {
  const s = await states.get(file);
  if (s === undefined || s === null) return;
  if (s.node !== null) await flush(file);
  await s.chain;
};

/**
 * Run a write of another kind (a text edit) in `file`'s order, after its
 * pending move; the base is refetched after it. `wrote` says from the result
 * whether the file changed (and so a rebuild follows).
 */
export const enqueueWrite = async <T>(file: string, write: () => Promise<T>, wrote: (result: T) => boolean): Promise<T> => {
  const send = async (): Promise<T> => {
    sent();
    const result = await write();
    if (!wrote(result)) notWritten();
    return result;
  };
  const s = await stateFor(file);
  if (s === null) return send();
  if (s.node !== null) await flush(file);
  let result!: T;
  s.writing = true;
  markPending(s);
  s.chain = s.chain.then(async () => {
    try { result = await send(); } finally {
      s.writing = false;
      markPending(s);
      // The file changed under a base this page no longer has: start again from the server's.
      states.delete(file);
    }
  });
  await s.chain;
  return result;
};

const MAX_TRIES = 3;

const writeMove = async (s: FileState): Promise<void> => {
  const nodeId = s.node;
  if (nodeId === null || s.conflict !== null) return;
  const anchor = anchorNow(s.tree, nodeId);
  const target = anchor === null ? null : indexOf(s.base, anchor);
  if (anchor === null || target === null) return;
  s.writing = true;
  markPending(s);
  try {
    for (let tries = 1; ; tries += 1) {
      sent();
      const answer = await postMove(s, nodeId, target);
      if (answer.kind !== "written" || !answer.changed) notWritten();
      if (answer.kind === "written") { land(s, nodeId, anchor, answer.view); return; }
      if (answer.kind === "stale") { showConflict(s, nodeId, answer.view); return; }
      if (answer.kind === "refused") { rollBack(s, nodeId, `Not moved: ${answer.reason}`); return; }
      if (answer.kind === "preview") return;
      if (tries >= MAX_TRIES) { showRetry(s, nodeId, answer.reason); return; }
      await new Promise((resolve) => { window.setTimeout(resolve, 500 * 2 ** tries); });
    }
  } finally {
    s.writing = false;
    markPending(s);
  }
};

type MoveAnswer =
  | { readonly kind: "written"; readonly view: ViewFile; readonly changed: boolean }
  | { readonly kind: "preview"; readonly before: string; readonly after: string }
  | { readonly kind: "stale"; readonly view: ViewFile | null }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string };

const postMove = async (s: Pick<FileState, "file" | "base">, nodeId: string, target: IndexTarget, dryRun = false): Promise<MoveAnswer> => {
  try {
    const response = await fetch(`/__dev/ast-move?file=${encodeURIComponent(s.file)}`, {
      method: "POST", headers: headers(true),
      body: JSON.stringify({ digest: s.base.digest, id: nodeId, ...target, ...(dryRun ? { dryRun: true } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let body: { view?: ViewFile; reason?: string; stale?: boolean; before?: string; after?: string; written?: boolean } = {};
    try { body = JSON.parse(text) as typeof body; } catch { /* plain text from the guard */ }
    if (response.ok && body.before !== undefined && body.after !== undefined) return { kind: "preview", before: body.before, after: body.after };
    if (response.ok && body.view !== undefined) return { kind: "written", view: body.view, changed: body.written !== false };
    if (response.status === 409 && body.stale === true) return { kind: "stale", view: body.view ?? null };
    if (response.status === 422 || response.status === 409) return { kind: "refused", reason: reasonIn(text, response.status) };
    return { kind: "failed", reason: reasonIn(text, response.status) };
  } catch (error) {
    return { kind: "failed", reason: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * The write of `nodeId` to `sent` landed and the file is now `view`. The
 * local tree may have moved on since it was sent (steps during the write):
 * the tree as the write left it is paired with `view` to remap the page's
 * spans and ids, and what moved since becomes a pending move on the new base.
 */
const land = (s: FileState, nodeId: string, sent: Anchor, view: ViewFile): void => {
  const asSent = localTree(s.base);
  moveLocal(asSent, nodeId, sent);
  const pairing = pairTrees(asSent, view);
  if (pairing === null) { needsReload(s, "the file after the move is not what this page expected"); return; }
  remapPage(s.file, pairing);
  const now = anchorNow(s.tree, nodeId);
  const newId = pairing.ids.get(nodeId);
  s.base = view;
  s.tree = localTree(view);
  s.places.clear();
  s.node = null;
  setView(s.file, view);
  // Steps taken while the write was out: carried over to the new base.
  const carried = now === null || newId === undefined ? null : translate(now, pairing);
  if (carried !== null && newId !== undefined && moveLocal(s.tree, newId, carried)
    && !sameAnchor(anchorNow(s.tree, newId), anchorInBase(view, newId))) {
    s.node = newId;
    s.timer = window.setTimeout(() => { void flush(s.file); }, QUIET_MS);
  } else if (newId !== undefined) {
    s.tree = localTree(view);
  }
  markPending(s);
  document.dispatchEvent(new CustomEvent<string>(LANDED_EVENT, { detail: s.file }));
};

const translate = (anchor: Anchor, pairing: Pairing): Anchor | null => {
  const containerId = pairing.ids.get(anchor.containerId);
  const beforeId = anchor.beforeId === null ? null : pairing.ids.get(anchor.beforeId);
  return containerId === undefined || beforeId === undefined ? null : { containerId, beforeId };
};

/** Give every element of `file` on the page its span in the file as it now is; drop the ones that cannot be placed. */
const remapPage = (file: string, pairing: Pairing): void => {
  const prefix = `${file}:`;
  for (const el of document.querySelectorAll<HTMLElement>("[data-src]")) {
    const src = el.dataset["src"] ?? "";
    if (!src.startsWith(prefix)) continue;
    const [start, end] = src.slice(prefix.length).split("-").map(Number);
    if (start === undefined || end === undefined || Number.isNaN(start) || Number.isNaN(end)) continue;
    const to = remapRange({ start, end }, pairing.ranges);
    if (to === null) delete el.dataset["src"];
    else el.dataset["src"] = `${file}:${to.start}-${to.end}`;
  }
};

/** Put `nodeId` back where the base has it, on the page too, and say why. */
const rollBack = (s: FileState, nodeId: string, message: string): void => {
  const home = anchorInBase(s.base, nodeId);
  if (home !== null && moveLocal(s.tree, nodeId, home)) placeOnPage(s, nodeId);
  s.node = null;
  const el = elementOf(s.file, s.tree.byId.get(nodeId)!.base);
  if (el !== null) attachNotice(el, errorBox(message));
};

const needsReload = (s: FileState, why: string): void => {
  s.node = null;
  states.delete(s.file);
  console.warn(`[source-edit] ${why}; reloading`);
  location.reload();
};

// ---- the notices: a write that keeps failing, a file that changed underneath

addStyles(`
.dev-edit-notice {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-block: 6px; padding: 6px 8px;
  font: 0.8125rem/1.45 system-ui, sans-serif; color: var(--text-color, #1b1b21);
  border-radius: var(--radius-md, 6px); background: color-mix(in srgb, var(--warning-color, #b26a00) 14%, transparent);
}
.dev-edit-notice > span { flex: 1 1 16rem; }
.dev-edit-notice button {
  min-block-size: 32px; padding-inline: 10px; border: 0; border-radius: 4px; font: 500 0.8125rem/1 system-ui, sans-serif;
  color: inherit; background: color-mix(in srgb, currentColor 10%, transparent); cursor: pointer;
}
.dev-edit-diff { flex-basis: 100%; margin: 0; max-block-size: 16rem; overflow: auto; font: 0.75rem/1.45 ui-monospace, monospace; white-space: pre; }
.dev-edit-diff ins { text-decoration: none; background: color-mix(in srgb, #1a7f37 18%, transparent); }
.dev-edit-diff del { text-decoration: none; background: color-mix(in srgb, #cf222e 18%, transparent); }
`);

const attachNotice = (el: HTMLElement, box: HTMLElement): void => {
  el.querySelector(":scope > .dev-edit-notice, :scope > .dev-source-error")?.remove();
  if (!box.classList.contains("dev-edit-notice")) box.addEventListener("click", () => box.remove());
  el.append(box);
};

/** A notice with action buttons (a write that failed, a file that changed); it stays until acted on. */
export const notice = (message: string, actions: readonly [string, () => void][]): HTMLElement => {
  const box = document.createElement("div");
  box.className = "dev-edit-notice";
  box.setAttribute("role", "alert");
  const text = document.createElement("span");
  text.textContent = message;
  box.append(text);
  for (const [label, run] of actions) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", (event) => { event.stopPropagation(); run(); });
    box.append(b);
  }
  return box;
};

const showRetry = (s: FileState, nodeId: string, reason: string): void => {
  const el = elementOf(s.file, s.tree.byId.get(nodeId)!.base);
  const box = notice(`Not written yet: ${reason}.`, [
    ["Retry", () => { box.remove(); void flush(s.file); }],
    ["Undo the move", () => { box.remove(); rollBack(s, nodeId, "Move undone."); markPending(s); }],
  ]);
  if (el !== null) attachNotice(el, box);
};

const showConflict = (s: FileState, nodeId: string, current: ViewFile | null): void => {
  const el = elementOf(s.file, s.tree.byId.get(nodeId)!.base);
  const keep = rebaseOnto(s, nodeId, current);
  const actions: [string, () => void][] = [];
  if (keep !== null) {
    actions.push(["Compare", () => { void showDiff(s, box, keep); }], ["Keep my move", () => { void keepMine(s, box, keep); }]);
  }
  actions.push(["Take the file", () => { location.reload(); }]);
  const box = notice(
    keep === null
      ? "The file changed outside this page, and this move cannot be placed on it. Take the file to see it as it is."
      : "The file changed outside this page. Your move is shown but not written.",
    actions,
  );
  s.conflict = { box };
  markPending(s);
  if (el !== null) attachNotice(el, box);
};

/** The pending move of `nodeId` expressed on `current`, found by its and its neighbours' text; null when that is not unique. */
const rebaseOnto = (s: FileState, nodeId: string, current: ViewFile | null): { readonly base: ViewFile; readonly id: string; readonly target: IndexTarget } | null => {
  const anchor = anchorNow(s.tree, nodeId);
  if (current === null || anchor === null) return null;
  const same = (id: string | null): string | null | undefined => {
    if (id === null) return null;
    const old = findById(s.base, id);
    if (old === undefined) return undefined;
    const matches: string[] = [];
    const visit = (n: ViewFile["root"]): void => {
      if (n.kind === old.kind && n.excerpt === old.excerpt) matches.push(n.id);
      for (const c of n.children) visit(c);
    };
    visit(current.root);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const id = same(nodeId);
  const containerId = anchor.containerId === s.base.root.id ? current.root.id : same(anchor.containerId);
  const beforeId = same(anchor.beforeId);
  if (typeof id !== "string" || typeof containerId !== "string" || beforeId === undefined) return null;
  const target = indexOf(current, { containerId, beforeId });
  return target === null ? null : { base: current, id, target };
};

const keepMine = async (s: FileState, box: HTMLElement, keep: { readonly base: ViewFile; readonly id: string; readonly target: IndexTarget }): Promise<void> => {
  sent();
  const answer = await postMove({ ...s, base: keep.base }, keep.id, keep.target);
  if (answer.kind !== "written" || !answer.changed) notWritten();
  if (answer.kind !== "written") {
    const why = answer.kind === "stale" ? "the file changed again" : (answer.kind === "preview" ? "no write" : answer.reason);
    box.querySelector("span")!.textContent = `Not written: ${why}. Take the file to start again.`;
    return;
  }
  // Written onto the new file: the rebuild that follows reloads the page with
  // the merged file (until then this page's spans are the old base's, so the
  // next edit's lookups fail safe rather than write).
  box.remove();
  s.conflict = null;
  s.node = null;
  states.delete(s.file);
  markPending(s);
  document.dispatchEvent(new CustomEvent<string>(STALE_PAGE_EVENT, { detail: s.file }));
};

const showDiff = async (s: FileState, box: HTMLElement, keep: { readonly base: ViewFile; readonly id: string; readonly target: IndexTarget }): Promise<void> => {
  box.querySelector(".dev-edit-diff")?.remove();
  const answer = await postMove({ ...s, base: keep.base }, keep.id, keep.target, true);
  const pre = document.createElement("pre");
  pre.className = "dev-edit-diff";
  if (answer.kind === "preview") {
    const { diffLines } = await import("diff");
    for (const part of diffLines(answer.before, answer.after)) {
      const piece = document.createElement(part.added ? "ins" : (part.removed ? "del" : "span"));
      piece.textContent = part.added || part.removed ? part.value : contextOf(part.value);
      pre.append(piece);
    }
  } else {
    pre.textContent = `No preview: ${answer.kind === "written" ? "nothing would change" : (answer.kind === "stale" ? "the file changed again" : answer.reason)}`;
  }
  box.append(pre);
};

/** Unchanged lines between changes, cut to three on each side. */
const contextOf = (text: string): string => {
  const lines = text.split("\n");
  if (lines.length <= 8) return text;
  return [...lines.slice(0, 3), "…", ...lines.slice(-4)].join("\n");
};

// The page is being left: write what is pending (a keepalive request outlives the page).
window.addEventListener("pagehide", () => {
  for (const file of pendingFiles) void flush(file);
});
