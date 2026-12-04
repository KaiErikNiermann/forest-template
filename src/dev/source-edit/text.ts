/*
 * Editing a paragraph's text in place (TASK-1.3): double-click (or, on a
 * touch screen, double-tap: taps.ts) a paragraph, list item or table cell, type, then Shift+Enter or click away to write it back;
 * Escape puts it back as it was. In a paragraph or list item Enter splits it at the caret, Backspace at its start joins it to
 * the block before, and in a list item Tab and Shift+Tab nest and unnest it (TASK-1.21, prose/typing.ts over
 * /__dev/ast-typing); elsewhere Enter saves. Both Enter keys are rebindable (hotkeys.ts).
 *
 * Inline elements (formulas, citations, links) stay as they are: they are
 * atoms the caret moves around but not into, and their source is kept byte
 * for byte. \em, \strong and \code are scopes instead (TASK-1.42): their
 * text is edited in place inside the open paragraph, in their own style,
 * and their source is rebuilt from it as the paragraph's is. The text between them maps to the source between them
 * (src/build/prose/text-edit.ts says why this needs no spans on text), and
 * a paragraph opens only when that mapping is exact. The write is the
 * smallest splice of the body, through /__dev/source-edit.
 *
 * Typing a backslash and a name (\ul, \li, …) opens a menu of the elements
 * that may be inserted from here (TASK-1.4, prefix.ts): choosing one saves
 * the text without the prefix, inserts the element through the AST editor
 * (/__dev/ast-insert), and once the page has rebuilt opens the new element
 * for typing.
 */

import { formatSourceSpan, type SourceSpan, type SpanEdit } from "../../build/source-span";
import type { CompletionEntry } from "@forester/core";
import { completionsAt } from "./completions";
import { bodyOf, editedBody, encodeShown, gapsAgree, replant, segment, spliceText, writeSplice, textProblem, type ByteRange, type Segments } from "../../build/prose/text-edit";
import { matchTrees } from "../../build/prose/tree-match";
import type { Insertion } from "../../build/prose/insertions";
import type { ViewFile, ViewNode } from "../../build/prose/view";
import { bindings, pressed, type HotkeyAction } from "../hotkeys";
import { addStyles, confirmWrite, errorBox, isSurface, LIVE_EDITOR, onContentSwapped, openInEditor, readFile, readSource, registerBusy, registerOpener, spanOf, whileOpening, writeSource, type EditOutcome } from "./core";
import { markStale, pageBehindFile } from "./blocks";
import { createPrefixMenu, insertionRows, type MenuRow, type PrefixMenu } from "./prefix";
import { lastPointerWasTouch, onDoubleTap } from "./taps";
import { diffView, enqueueWrite, holdPage, notice, settled, stageWrite, STALE_PAGE_EVENT, unstageWrite } from "./pending";
import { elementOf, findById, headers, LOOSE_PARAGRAPH, nodeAt, nodeOf, rememberAcrossReload, setView, takeRemembered, viewOf } from "./views";
import { clearMarks, markRegion, respan } from "./respan";
import { drawInsertedAfter } from "./draw-nodes";
import { showsNothing } from "./empty";
import { indentItem, mergeElement, outdentItem, splitElement } from "./typing-page";
import { FORMULA_CLOSED, type FormulaClosed } from "../events";

/** The kinds whose text can be edited here, when all their content is inline (an \\em's own text too, so a new one can be typed into). */
const EDITABLE = new Set(["p", "#loose", "li", "td", "th", "em", "strong", "code"]);

/**
 * An element's children mapped onto its source: its text gaps, the atoms
 * between them, and the atoms that are scopes of their own (an \em, \strong
 * or \code), each mapped the same way and edited in place.
 */
interface Mapping {
  readonly el: HTMLElement;
  /** The element's source; `body` is its braced body within it. */
  readonly bytes: Uint8Array;
  readonly body: ByteRange;
  readonly segments: Segments;
  readonly atoms: readonly HTMLElement[];
  /** The gap texts as the page showed them when editing began. */
  readonly shown: readonly string[];
  /** The atoms that are editable scopes, by element. */
  readonly inner: ReadonlyMap<HTMLElement, Mapping>;
}

interface Session extends Mapping {
  readonly span: SourceSpan;
  /** The atoms locked against typing, at every depth (formulas, links; not the scopes). */
  readonly locked: readonly HTMLElement[];
  /** The body this session last wrote, when it wrote one and stayed open (a save before a rewrite that was refused): later writes diff against it, not the source it opened on. */
  written: string | null;
  /** The children as they were, to put back on Escape or a failed write. */
  readonly snapshot: readonly Node[];
  /** The view node edited, for inserting after it. */
  readonly id: string;
  /** What may be inserted from here, or why nothing can; fetched when the menu first opens. */
  insertions: Promise<readonly Insertion[] | string> | null;
  /** The forest's trees as link completions, or why they could not be had; fetched when `[[` is first typed. */
  trees: Promise<readonly CompletionEntry[] | string> | null;
  /** Text selected when a link was started with the link key: it becomes the link's text, and the `[[` follows it at `end`. */
  link: { readonly text: string; readonly end: number } | null;
  /** A body committed but not yet sent (pending.ts stageWrite), and the children that showed it: reopening resumes this session, and Escape then returns to it. */
  staged: { readonly body: string; readonly nodes: readonly Node[] } | null;
}

let session: Session | null = null;
/** Sessions whose commit is staged, by element: reopening one before its write is sent edits on, and both edits go as one write. */
const stagedSessions = new WeakMap<HTMLElement, Session>();
let writing = false;

const decoder = new TextDecoder();
/** Holds the caret in an empty scope (a fresh \\em{}), which has no text for it otherwise; never written. */
const HOLD = "\u200B";
/** An element of the page's own content: not text, and not something an editor put there (core.ts SURFACE_ATTR). */
const isAtom = (node: Node): node is HTMLElement => node.nodeType === Node.ELEMENT_NODE && !isSurface(node);

/** The page's gap texts around `atoms` among `el`'s children, and whether each atom is still there. */
const readGaps = (el: HTMLElement, atoms: readonly HTMLElement[]): { gaps: string[]; kept: boolean[] } => {
  const kept = atoms.map((a) => a.parentNode === el);
  const gaps = [""];
  for (const child of el.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) gaps[gaps.length - 1] += (child.textContent ?? "").replaceAll(HOLD, "");
    else if (atoms.includes(child as HTMLElement)) gaps.push("");
    // Anything else typed into the paragraph (a <br>, a stray wrapper) counts as its text.
    else if (isAtom(child)) gaps[gaps.length - 1] += (child.textContent ?? "").replaceAll(HOLD, "");
  }
  return { gaps, kept };
};

type Opening = { readonly ok: true; readonly session: Session } | { readonly ok: false; readonly reason: string };

const LIST_KINDS: ReadonlySet<string> = new Set(["ul", "ol"]);

/**
 * Whether the editor takes `node`: one holding only inline content, or a list
 * item whose own text is followed by nested lists (kept as they are, as atoms).
 */
const isEditableNode = (node: ViewNode | undefined): boolean => {
  if (node === undefined || !EDITABLE.has(node.kind)) return false;
  const firstBlock = node.children.findIndex((c) => c.role !== "inline");
  if (firstBlock === -1) return true;
  return node.kind === "li" && node.children.slice(firstBlock).every((c) => LIST_KINDS.has(c.kind));
};

/** The nested list that ends a list item, if it holds one: the caret stays before it. */
const trailingList = (el: HTMLElement): HTMLElement | null =>
  [...el.children].find((c): c is HTMLElement => c instanceof HTMLElement && c.matches("ul, ol")) ?? null;

/** Collapse the caret at the end of the open item's own text: before a nested list it holds, else at its end. */
const caretToTextEnd = (el: HTMLElement): void => {
  const list = trailingList(el);
  const selection = window.getSelection();
  if (list === null) { selection?.collapse(el, el.childNodes.length); return; }
  // Before the white space that separates the text from the list (the source's line break), so what is typed keeps it after.
  const text = list.previousSibling;
  if (text?.nodeType === Node.TEXT_NODE) { selection?.collapse(text, (text as Text).data.replace(/[ \t\n\r]+$/, "").length); return; }
  selection?.collapse(el, [...el.childNodes].indexOf(list));
};

/** Whether the caret sits at the end of the open item's own text, right before the nested list it holds. */
const caretBeforeList = (el: HTMLElement): boolean => {
  const list = trailingList(el);
  const selection = window.getSelection();
  if (list === null || selection === null || selection.rangeCount === 0 || !selection.isCollapsed) return false;
  const caret = document.createRange();
  caret.setStart(selection.anchorNode ?? el, selection.anchorOffset);
  const before = document.createRange();
  before.setStartBefore(list);
  // Past the list already: not before it.
  if (caret.compareBoundaryPoints(Range.START_TO_START, before) > 0) return false;
  caret.setEndBefore(list);
  return /^[ \t\n\r]*$/.test(caret.toString());
};

/** Map `el`'s children onto its source, or say why they do not map. */
const open = async (el: HTMLElement): Promise<Opening> => {
  // After a rewrite of the file's structure (a split, an insertion) every span here is stale until the rebuild lands.
  if (pageBehindFile()) return { ok: false, reason: "the page is catching up with an edit: open it again once it has rebuilt" };
  const first = spanOf(el);
  if (first === null) return { ok: false, reason: "this element names no source" };
  // Earlier edits to this file are written first: the source read below is then current, and so is the span.
  await settled(first.file);
  const span = spanOf(el);
  if (span === null) return { ok: false, reason: "this element names no source" };
  const view = await viewOf(span.file);
  // Said as such: "not editable here" would send one looking at the markup.
  if (view === null) return { ok: false, reason: "this file's tree could not be loaded from the dev server" };
  const node = nodeOf(view, el, span);
  if (!isEditableNode(node)) return { ok: false, reason: "only paragraphs, list items and cells holding text can be edited here" };
  const text = await readSource(span);
  if (text === null) return { ok: false, reason: "the source could not be read" };
  const bytes = new TextEncoder().encode(text);
  // A loose run (render/loose.ts) has no command of its own: its body is all of it.
  const body = node!.kind === "#loose" ? { start: 0, end: bytes.length } : bodyOf(bytes);
  if (body === null) return { ok: false, reason: "no braced body to edit" };
  const mapped = mapElement(el, span, bytes, body, view);
  if (!mapped.ok) return mapped;
  const { mapping } = mapped;
  const snapshot = [...el.childNodes].map((n) => n.cloneNode(true));
  return { ok: true, session: { ...mapping, span, locked: lockedAtoms(mapping), snapshot, id: node!.id, written: null, insertions: null, trees: null, link: null, staged: null } };
};

/** The inline kinds edited in place as scopes of the paragraph that holds them. */
const SCOPE_KINDS: ReadonlySet<string> = new Set(["em", "strong", "code"]);

/**
 * Map `el`'s children onto `bytes` (its source, at `span`): or why they do not
 * map. An atom that is an \em, \strong or \code whose own children map is a
 * scope, mapped the same way; one that does not map stays an atom, kept byte
 * for byte as before.
 */
const mapElement = (el: HTMLElement, span: SourceSpan, bytes: Uint8Array, body: ByteRange, view: ViewFile): { readonly ok: true; readonly mapping: Mapping } | { readonly ok: false; readonly reason: string } => {
  const atoms = [...el.childNodes].filter(isAtom);
  const ranges: ByteRange[] = [];
  const inner = new Map<HTMLElement, Mapping>();
  for (const atom of atoms) {
    const s = spanOf(atom);
    if (s?.file !== span.file) return { ok: false, reason: `a ${atom.tagName.toLowerCase()} here names no source of its own` };
    const range = { start: s.start - span.start, end: s.end - span.start };
    ranges.push(range);
    const kind = atom.tagName.toLowerCase();
    if (!SCOPE_KINDS.has(kind) || !isEditableNode(nodeAt(view, s.start, s.end))) continue;
    const own = bytes.subarray(range.start, range.end);
    const ownBody = bodyOf(own);
    const mapped = ownBody === null ? null : mapElement(atom, s, own, ownBody, view);
    if (mapped?.ok === true) inner.set(atom, mapped.mapping);
  }
  const segments = segment(bytes, body, ranges);
  const { gaps } = readGaps(el, atoms);
  if (segments === null || !gapsAgree(segments.gaps, gaps)) return { ok: false, reason: "the text on the page does not map back to its source exactly" };
  return { ok: true, mapping: { el, bytes, body, segments, atoms, shown: gaps, inner } };
};

/** The atoms of `m` and of its scopes that are not scopes themselves: locked while editing. */
const lockedAtoms = (m: Mapping): HTMLElement[] =>
  m.atoms.flatMap((a) => { const sub = m.inner.get(a); return sub === undefined ? [a] : lockedAtoms(sub); });

/** Every element whose own text is edited in the session: the element itself and its scopes, at every depth. */
const scopesOf = (m: Mapping): HTMLElement[] => [m.el, ...[...m.inner.values()].flatMap(scopesOf)];

/** The innermost scope of the session that holds `node`, or null outside it. */
const scopeAt = (current: Session, node: Node | null): HTMLElement | null => {
  const scopes = scopesOf(current);
  for (let at: Node | null = node; at !== null; at = at.parentNode) {
    if (at instanceof HTMLElement && scopes.includes(at)) return at;
    if (at === current.el) break;
  }
  return null;
};

/** A text node whose parent is one of the session's scopes: text typed here, not inside an atom. */
const isOwnText = (current: Session, node: Node): node is Text =>
  node.nodeType === Node.TEXT_NODE && node.parentNode instanceof HTMLElement && scopesOf(current).includes(node.parentNode);

const finish = (restore: boolean): void => {
  const current = session;
  if (current === null) return;
  session = null;
  menu?.hide();
  // A resumed session goes back to what its staged commit showed, which stays staged.
  if (restore && current.staged !== null) current.el.replaceChildren(...current.staged.nodes.map((n) => n.cloneNode(true)));
  else if (restore) current.el.replaceChildren(...current.snapshot);
  current.el.removeAttribute("contenteditable");
  // An error from this session no longer applies once it ends.
  if (current.el.nextElementSibling?.classList.contains("dev-source-error") === true) current.el.nextElementSibling.remove();
  current.el.classList.remove("dev-text-editing");
  for (const atom of current.locked) atom.removeAttribute("contenteditable");
  for (const text of textsOf(current.el)) if (text.data.includes(HOLD)) text.data = text.data.replaceAll(HOLD, "");
  for (const scope of scopesOf(current)) delete scope.dataset["caretScope"];
  if (restore && current.staged !== null) stage(current, current.staged.body);
};

const fail = (el: HTMLElement, message: string, detail?: string): void => {
  if (el.nextElementSibling?.classList.contains("dev-source-error") === true) el.nextElementSibling.remove();
  const box = errorBox(message, detail);
  box.addEventListener("click", () => box.remove());
  el.after(box);
};

/**
 * Take every \em, \strong and \code of the session that holds nothing (not
 * even a space) out of the page, so the body read next has none: an inline
 * style is a property of its text and goes with it. Ctrl+B writes \em{} at
 * once, so one left untyped would otherwise stay in the file, unseen. One
 * holding the caret for an insertion holds its marks, so it stays.
 */
const dropEmptyScopes = (current: Session): void => {
  for (const scope of scopesOf(current)) {
    if (scope !== current.el && current.el.contains(scope) && showsNothing(scope, true)) scope.remove();
  }
};

/** What the session's element now holds, as the new body of its source, or why it cannot be written. */
const bodyNow = (current: Session): Derived => {
  dropEmptyScopes(current);
  return derive(current);
};

/** Where an element's source lies in a body about to be written, as UTF-16 offsets into it. */
interface Placed { readonly el: HTMLElement; readonly start: number; readonly end: number }

/** A rebuilt body, with where each atom and scope of it (at every depth) now lies in it. */
type Derived = { readonly ok: true; readonly body: string; readonly placed: readonly Placed[] } | { readonly ok: false; readonly reason: string };

/**
 * The new body of `m`'s source from the page: its gaps as they now read, each
 * kept atom byte for byte, except a scope, whose source is rebuilt the same way
 * from its own text (an \em whose text was all deleted goes with it).
 */
const derive = (m: Mapping): Derived => {
  const { gaps, kept } = readGaps(m.el, m.atoms);
  const atoms = [...m.segments.atoms];
  // A scope's own placements, and how far into its source its body starts (`\em{`).
  const within: { readonly head: number; readonly placed: readonly Placed[] }[] = m.atoms.map(() => ({ head: 0, placed: [] }));
  for (const [i, atom] of m.atoms.entries()) {
    const sub = m.inner.get(atom);
    if (sub === undefined || kept[i] !== true) continue;
    const edit = derive(sub);
    if (!edit.ok) return edit;
    const head = decoder.decode(sub.bytes.subarray(0, sub.body.start));
    atoms[i] = head + edit.body + decoder.decode(sub.bytes.subarray(sub.body.end));
    within[i] = { head: head.length, placed: edit.placed };
  }
  const edit = editedBody({ gaps: m.segments.gaps, atoms }, m.shown, gaps, kept, m.atoms.map((a) => a.matches("ul, ol")));
  if (!edit.ok) return edit;
  // Outer before inner: placing an atom moves what is inside it, and a scope's atoms are then placed on their own.
  const placed = m.atoms.flatMap((atom, i) => {
    const at = edit.atomAt[i] ?? -1;
    if (at === -1) return [];
    const { head, placed: inner } = within[i]!;
    return [{ el: atom, start: at, end: at + atoms[i]!.length }, ...inner.map((p) => ({ el: p.el, start: at + head + p.start, end: at + head + p.end }))];
  });
  return { ok: true, body: edit.body, placed };
};

/** The body the file holds for this session as far as the page knows: what it last wrote, else what it opened on. */
const lastWritten = (current: Session): string => current.written ?? decoder.decode(current.bytes.subarray(current.body.start, current.body.end));

/** The session's element's whole source with `body` as its body. */
const sourceWith = (current: Session, body: string): string =>
  decoder.decode(current.bytes.subarray(0, current.body.start)) + body + decoder.decode(current.bytes.subarray(current.body.end));

/**
 * Write `body` as the session's new source body, if it changed. The session's
 * bytes are its element's source when it opened; the element's span may have
 * moved since (earlier writes landing), so the place is read from it now.
 */
const writeBody = async (current: Session, body: string, placed?: readonly Placed[]): Promise<EditOutcome> => {
  const oldBody = lastWritten(current);
  // With a few bytes of context each side: a target the file shifted under is refused, never written into.
  const splice = writeSplice(oldBody, body);
  if (splice === null) return { ok: true, changed: false };
  const live = spanOf(current.el) ?? current.span;
  const at = live.start + current.body.start;
  const target = { file: live.file, start: at + splice.start, end: at + splice.end };
  const expected = splice.expected;
  // A stand-in host: writeSource gives its host the edited span, but the
  // paragraph keeps its own (shifted with the rest of the page).
  const host = document.createElement("span");
  host.dataset["src"] = formatSourceSpan(target);
  // Where the element's atoms and scopes now lie is known exactly from how the body was built; a diff
  // cannot say it: \em{} written before \em{asdas} diffs as `}\em{` inside the old one, which then
  // seemed to grow over the new (seen on 0007, 2026-12-02). Without that knowledge (the page changed
  // since), the page's spans move by the write's own edit, which drops any it cuts into until a rebuild.
  const derived = placed === undefined ? derive(current) : null;
  const placement = placed ?? (derived?.ok === true && derived.body === body ? derived.placed : null);
  const encoder = new TextEncoder();
  const changed = placement === null ? undefined : { file: live.file, start: at, oldEnd: at + encoder.encode(oldBody).length, newEnd: at + encoder.encode(body).length };
  const before = new Map([...current.el.querySelectorAll<HTMLElement>("[data-src]")].map((el) => [el, spanOf(el)] as const));
  const written = await writeSource(host, target, expected, splice.text, changed);
  if (!written.ok) return written;
  if (placement !== null) placeSpans(live.file, at, body, placement, before);
  current.written = body;
  confirmWrite(current.el);
  return { ok: true, changed: true };
};

/**
 * Give each placed element the span its source now has in the file (`body` written at byte `at`), and
 * everything inside it with a span the same move: an atom's own bytes were written unchanged. Outer
 * placements come before inner ones, so a scope's atoms end up with their own.
 */
const placeSpans = (file: string, at: number, body: string, placed: readonly Placed[], before: ReadonlyMap<HTMLElement, SourceSpan | null>): void => {
  const encoder = new TextEncoder();
  const bytes = (to: number): number => encoder.encode(body.slice(0, to)).length;
  const own = new Set(placed.map((p) => p.el));
  for (const p of placed) {
    const start = at + bytes(p.start);
    p.el.dataset["src"] = formatSourceSpan({ file, start, end: at + bytes(p.end) });
    const old = before.get(p.el);
    if (old == null) continue;
    for (const inside of p.el.querySelectorAll<HTMLElement>("[data-src]")) {
      const was = before.get(inside);
      if (own.has(inside) || was == null) continue;
      inside.dataset["src"] = formatSourceSpan({ ...was, start: was.start + start - old.start, end: was.end + start - old.start });
    }
  }
};

/**
 * Write the session's text now, in its file's order; true when the file holds
 * what the page shows. A failure restores the text and keeps the error shown.
 */
const saveText = async (current: Session): Promise<boolean> => {
  const now = bodyNow(current);
  if (!now.ok) { fail(current.el, `Not saved: ${now.reason}.`); return false; }
  const written = await enqueueWrite(current.span.file, () => writeBody(current, now.body), (r) => r.ok && r.changed);
  if (!written.ok) { finish(true); fail(current.el, written.message, written.detail); return false; }
  return true;
};

/**
 * Close the session at once and write in the background (TASK-1.9): the page
 * already shows the text. The write waits for a quiet moment (stage), so
 * editing the same element again before then makes one write of both. A text
 * that cannot be written keeps the session open; a write that fails keeps the
 * text shown, with Retry and Revert, or, when the file changed underneath,
 * with a choice (showConflict).
 */
const commit = (): void => {
  const current = session;
  if (current === null || writing) return;
  const now = bodyNow(current);
  if (!now.ok) { fail(current.el, `Not saved: ${now.reason}.`); return; }
  finish(false);
  stage(current, now.body);
};

/** Write `body` after a quiet moment, unless the element is opened again first (resume). */
const stage = (current: Session, body: string): void => {
  current.staged = { body, nodes: [...current.el.childNodes].map((n) => n.cloneNode(true)) };
  stagedSessions.set(current.el, current);
  stageWrite(current.span.file, current, async () => {
    stagedSessions.delete(current.el);
    current.staged = null;
    await writeInBackground(current, body);
  });
};

/** `el`'s session, when its commit is staged and not yet sent: taken back, to edit on from where it was. */
const resume = (el: HTMLElement): Session | null => {
  const staged = stagedSessions.get(el);
  if (staged === undefined || !unstageWrite(staged.span.file, staged)) return null;
  stagedSessions.delete(el);
  return staged;
};

const writeInBackground = async (current: Session, body: string): Promise<void> => {
  const written = await enqueueWrite(current.span.file, () => writeBody(current, body), (r) => r.ok && r.changed);
  if (written.ok) return;
  if (written.stale === true) { showConflict(current, body); return; }
  const box = notice(`Not saved: ${written.message}`, [
    ["Retry", () => { box.remove(); void writeInBackground(current, body); }],
    ["Revert", () => { box.remove(); current.el.replaceChildren(...current.snapshot.map((n) => n.cloneNode(true))); }],
  ]);
  current.el.after(box);
};

/**
 * A text write refused because the file changed outside this page (another
 * editor, the extension, a second tab). The text stays shown and the page is
 * held, nothing is written, until one of: Compare (a diff of what keeping it
 * would write), Keep mine (the edit placed again where the element's source,
 * as this page knew it, now stands, if it stands there exactly once), Take
 * the file (reload), or Revert (the element as it was).
 */
const showConflict = (current: Session, body: string): void => {
  const release = holdPage();
  const file = current.span.file;
  const before = sourceWith(current, lastWritten(current));
  const after = sourceWith(current, body);
  /** The file now, and the keep-mine write on it (null when the element has no one place there). */
  const plan = async (): Promise<{ readonly text: string; readonly at: ReturnType<typeof replant> } | null> => {
    const text = await readFile(file);
    return text === null ? null : { text, at: replant(text, before, after) };
  };
  const NO_PLACE = "this text is no longer in the file exactly once, so the edit has no one place there";
  const say = (message: string): void => { box.querySelector("span")!.textContent = message; };
  const compare = async (): Promise<void> => {
    box.querySelector(".dev-edit-diff")?.remove();
    const p = await plan();
    if (p === null) box.append(diffView("No preview: the file could not be read"));
    else if (p.at === null) box.append(diffView(`No preview: ${NO_PLACE}`));
    else box.append(await diffView(p.text, spliceText(p.text, p.at)));
  };
  const keep = async (): Promise<void> => {
    const p = await plan();
    if (p?.at == null) { say(`Not saved: ${p === null ? "the file could not be read" : NO_PLACE}. Take the file to start again.`); return; }
    const target = { file, start: p.at.start, end: p.at.end };
    const host = document.createElement("span");
    host.dataset["src"] = formatSourceSpan(target);
    const at = p.at;
    const written = await enqueueWrite(file, () => writeSource(host, target, at.expected, at.text), (r) => r.ok);
    if (!written.ok) { say(`Not saved: ${written.stale === true ? "the file changed again" : written.message}. Take the file to start again.`); return; }
    // Written onto a file this page was not built from: its spans are stale until the rebuild that follows replaces it.
    box.remove();
    current.written = body;
    confirmWrite(current.el);
    markStale();
    document.dispatchEvent(new CustomEvent<string>(STALE_PAGE_EVENT, { detail: file }));
    release();
  };
  const box = notice("Not saved: the file changed outside this page. Your text is shown but not written.", [
    ["Compare", () => { void compare(); }],
    ["Keep mine", () => { void keep(); }],
    ["Take the file", () => { release(); location.reload(); }],
    ["Revert", () => { box.remove(); release(); current.el.replaceChildren(...current.snapshot.map((n) => n.cloneNode(true))); }],
  ]);
  current.el.after(box);
};

// ---- insertion by prefix ------------------------------------------------------

/** Where the page opens the element an insertion made, across the reload that follows it. */
const PENDING_KEY = "dev-prose-insert-focus";

/** Open node `id` of `file` for typing on the page the coming rebuild brings (an element another module inserted). */
export const openAfterRebuild = (file: string, id: string): void => { rememberAcrossReload(PENDING_KEY, file, id); };

/** Keep the keys typed from now on for a block that opens after the rebuild (an insertion); `replayHeldKeys` puts them in once it has. */
export const holdKeys = (): void => { collectKeys(); };

/** The keys held since `holdKeys`, typed into the editor now open, or dropped when none is. */
export const replayHeldKeys = async (): Promise<void> => {
  // The opener starts its session without waiting for it: give it a moment, still holding what is typed.
  for (let waited = 0; session === null && typeahead() !== null && waited < 3000; waited += 50) {
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
  const keys = stopCollecting();
  if (keys.length > 0 && session !== null) await replay(keys);
};

let menu: PrefixMenu | null = null;

/**
 * Inline markup the \\ menu offers inside text, written at the caret: `source` with `|`
 * where the caret goes. Offered before the block elements, which go after the text.
 */
/** An inline formula as the \\ menu writes it: opened in the formula editor at once, before the rebuild (openFormulaHere). */
const FORMULA_MARKUP = "#{|}";

const INLINE: readonly (Insertion & { readonly source: string })[] = [
  { name: "em", label: "Emphasis", source: String.raw`\em{|}` },
  { name: "strong", label: "Strong", source: String.raw`\strong{|}` },
  { name: "code", label: "Inline code", source: String.raw`\code{|}` },
  { name: "imath", label: "Inline formula", source: FORMULA_MARKUP },
].map((i) => ({ ...i, targetId: "", index: 0, after: "text", side: "inside" as const }));

/** The wrap shortcuts (hotkeys.ts, rebindable in the Dev options panel) and the inline markup each wraps the selection in. */
const WRAP_KEYS: readonly (readonly [HotkeyAction, string])[] = [["wrap-strong", "strong"], ["wrap-em", "em"], ["wrap-code", "code"]];

/** Marks the caret (or a selection's ends) in the page text while the body is rebuilt around it. */
const MARK = "\uE000";

const INLINE_FOCUS_KEY = "dev-inline-insert-focus";

/** A tree being named at the caret: `[[` (a link) or `\\transclude{` and what follows it, in the session's own text. */
const linkAtCaret = (current: Session): { readonly opener: "link" | "transclude"; readonly query: string; readonly text: Text; readonly start: number; readonly caret: number } | null => {
  const selection = window.getSelection();
  if (selection === null || !selection.isCollapsed || selection.anchorNode?.nodeType !== Node.TEXT_NODE) return null;
  const text = selection.anchorNode as Text;
  if (text.parentNode !== current.el) return null;
  const match = /(\[\[|\\transclude\{)([^[\]{}\n]*)$/.exec(text.data.slice(0, selection.anchorOffset));
  if (match === null) return null;
  return { opener: match[1] === "[[" ? "link" : "transclude", query: match[2] ?? "", text, start: selection.anchorOffset - match[0].length, caret: selection.anchorOffset };
};

/** The forest's trees, as the language server completes a link here (/__dev/lsp-completion, dev-lsp.ts). */
const fetchTrees = async (current: Session): Promise<readonly CompletionEntry[] | string> => {
  const entries = await completionsAt(current.span.file, current.span.start + current.body.start, "[[");
  if (typeof entries === "string") return entries;
  const trees = entries.filter((e) => e.kind === "tree");
  return trees.length === 0 ? "No trees to link to." : trees;
};

/** Which list the menu shows: insertions after a backslash, or trees after `[[`. */
let menuShows: "insertions" | "trees" = "insertions";

/** The menu key of the row that makes a new tree from what was typed (no address can start with it). */
const NEW_TREE = "\u0001new";

/** The trees matching `query`; for a transclusion, also a new tree named by it, unless it is a tree's address already. */
const treeRows = (trees: readonly CompletionEntry[], query: string, opener: "link" | "transclude"): readonly MenuRow[] => {
  const rows: MenuRow[] = matchTrees(trees, query).map((c) => ({ key: c.id, label: c.title === "" ? c.id : c.title, code: c.id, where: c.taxon }));
  if (opener === "transclude" && query.trim() !== "" && !trees.some((e) => e.insertText === query.trim())) {
    rows.push({ key: NEW_TREE, label: `New tree: ${query.trim()}`, code: "new", where: "a new file, transcluded here (thm: Title sets its taxon)" });
  }
  return rows;
};

/**
 * Write the link chosen for the `[[` at the caret: `[text](id)` when the link key
 * started it on selected text, else `[[id]]`, which forester shows with the tree's title.
 */
const chooseTree = async (current: Session, id: string): Promise<void> => {
  menu?.hide();
  const at = linkAtCaret(current);
  if (at === null || writing) return;
  if (at.opener === "transclude") {
    const range = document.createRange();
    range.setStart(at.text, at.start);
    range.setEnd(at.text, at.caret);
    range.deleteContents();
    await (id === NEW_TREE ? insertBlock(current, "/__dev/new-tree", { input: at.query.trim() }, "a new tree") : insertBlock(current, "/__dev/ast-insert", { name: "transclude", arg: id }, String.raw`\transclude`));
    return;
  }
  const label = current.link !== null && current.link.end === at.start && at.text.data.slice(at.start - current.link.text.length, at.start) === current.link.text ? current.link.text : null;
  current.link = null;
  const problem = label === null ? null : textProblem(label);
  if (problem !== null) { fail(current.el, `Not linked: ${problem}.`); return; }
  const from = label === null ? at.start : at.start - label.length;
  at.text.replaceData(from, at.caret - from, MARK);
  // What the link shows until the rebuild: its own text, else the tree's title as the completions name it.
  const trees = await (current.trees ?? Promise.resolve([]));
  const title = typeof trees === "string" ? undefined : trees.find((t) => t.insertText === id)?.documentation;
  await writeInline(current, label === null ? `[[${id}]]` : `[${encodeShown(label)}](${id})`, "block", label ?? (title === undefined || title === "" ? id : title));
};

/** Start a link at the caret: the selected text (the session's own) becomes its text, and `[[` opens the tree list after it. */
const startLink = (current: Session): void => {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const own = (node: Node): node is Text => isOwnText(current, node);
  if (!own(range.endContainer) || (!range.collapsed && range.startContainer !== range.endContainer)) { fail(current.el, "Not linked: select text in the paragraph itself, outside formulas and other markup."); return; }
  const text = range.endContainer;
  const end = range.endOffset;
  current.link = range.collapsed ? null : { text: text.data.slice(range.startOffset, end), end: end };
  text.insertData(end, "[[");
  selection.collapse(text, end + 2);
  void updateMenu();
};

/** The backslash prefix just before the caret in the session's own text, with its range; null when there is none. */
const prefixAtCaret = (current: Session): { readonly typed: string; readonly range: Range } | null => {
  const selection = window.getSelection();
  if (selection === null || !selection.isCollapsed || selection.anchorNode?.nodeType !== Node.TEXT_NODE) return null;
  const text = selection.anchorNode as Text;
  // Only text typed in the element or one of its scopes: not inside an atom or a stray wrapper.
  if (!isOwnText(current, text)) return null;
  const match = /\\([a-z]*)$/i.exec(text.data.slice(0, selection.anchorOffset));
  if (match === null) return null;
  const range = document.createRange();
  range.setStart(text, selection.anchorOffset - match[0].length);
  range.setEnd(text, selection.anchorOffset);
  return { typed: match[1] ?? "", range };
};

const fetchInsertions = async (current: Session): Promise<readonly Insertion[] | string> => {
  const view = await viewOf(current.span.file);
  if (view === null) return "This file's tree could not be loaded.";
  try {
    const response = await fetch(`/__dev/ast-insertions?file=${encodeURIComponent(current.span.file)}`, {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify({ digest: view.digest, id: current.id }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) return (JSON.parse(text) as { reason?: string }).reason ?? `Refused (${response.status}).`;
    const { insertions } = JSON.parse(text) as { insertions: readonly Insertion[] };
    return insertions.length === 0 ? "Nothing can be inserted here." : insertions;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

const caretRect = (range: Range, el: HTMLElement): DOMRect => {
  const rect = range.getBoundingClientRect();
  return rect.height === 0 ? el.getBoundingClientRect() : rect;
};

/** Counts updateMenu calls: one that awaited a fetch while a later one ran must not show (or hide) the menu after it. */
let menuGeneration = 0;

const updateMenu = async (): Promise<void> => {
  const current = session;
  if (current === null || menu === null) return;
  const generation = ++menuGeneration;
  if (linkAtCaret(current) !== null) {
    current.trees ??= fetchTrees(current);
    const trees = await current.trees;
    if (generation !== menuGeneration) return;
    // The text may have moved on while the list was fetched: read the caret again.
    const now = session === current ? linkAtCaret(current) : null;
    if (now === null) { menu.hide(); return; }
    const range = document.createRange();
    range.setStart(now.text, now.start);
    range.setEnd(now.text, now.caret);
    menuShows = "trees";
    menu.show(typeof trees === "string" ? trees : treeRows(trees, now.query, now.opener), caretRect(range, current.el));
    return;
  }
  const prefix = prefixAtCaret(current);
  if (prefix === null) { menu.hide(); return; }
  current.insertions ??= fetchInsertions(current);
  const fetched = await current.insertions;
  if (generation !== menuGeneration) return;
  const insertions = typeof fetched === "string" ? INLINE : [...INLINE, ...fetched];
  const now = session === current ? prefixAtCaret(current) : null;
  if (now === null) { menu.hide(); return; }
  menuShows = "insertions";
  menu.show(insertionRows(insertions, now.typed), caretRect(now.range, current.el));
};

/**
 * Write `markup` (with `|` for where typing continues) in place of the marks the page
 * text now holds: the selection to wrap between two, or one at the caret. The body is
 * rebuilt from the page text with the marks kept, every other byte as it was; after the
 * rebuild, the new element opens in its editor.
 */
const writeInline = async (current: Session, markup: string, reopen: "inserted" | "block" = "inserted", shown?: string): Promise<void> => {
  writing = true;
  if (typeahead() === null) collectKeys();
  let reopens = false;
  let opened = false;
  try {
    const edit = bodyNow(current);
    // Where the inserted element goes on the page, if it is drawn here before the rebuild (a formula).
    const spot = markedRange(current.el);
    // The marks were only for reading the body: out of the page at once, so they never show, nor stay if the write is refused.
    unmark(current.el);
    if (!edit.ok) { fail(current.el, `Not inserted: ${edit.reason}.`); return; }
    const [first, ...rest] = edit.body.split(MARK);
    if (first === undefined || rest.length === 0) { fail(current.el, "Not inserted: the caret was lost."); return; }
    const inner = rest.length === 2 ? rest[0]! : "";
    const bar = markup.indexOf("|");
    const written = bar === -1 ? markup : markup.slice(0, bar) + inner + markup.slice(bar + 1);
    const body = first + written + rest.at(-1)!;
    const live = spanOf(current.el) ?? current.span;
    const start = live.start + current.body.start + new TextEncoder().encode(first).length;
    // Placements were read with the marks in the body: past them they move by what replaced them, and an atom
    // between two marks (a wrapped selection) goes inside the markup.
    const opening = bar === -1 ? markup.length : bar;
    const moved = (o: number): number => {
      if (o <= first.length) return o;
      if (rest.length === 2 && o <= first.length + 1 + inner.length) return first.length + opening + (o - first.length - 1);
      return o - rest.length + written.length - inner.length;
    };
    const result = await writeBody(current, body, edit.placed.map((p) => ({ el: p.el, start: moved(p.start), end: moved(p.end) })));
    if (!result.ok) { fail(current.el, result.message, result.detail); return; }
    const src = formatSourceSpan({ file: live.file, start, end: start + new TextEncoder().encode(written).length });
    if (reopen === "inserted" && markup === FORMULA_MARKUP && spot !== null && await openFormulaHere(current, spot, src)) { reopens = true; return; }
    const tag = INLINE_TAG.exec(markup)?.[1];
    if (spot !== null && (reopen === "block" ? await openAfterLink(current, spot, src, shown ?? "") : tag !== undefined && await openInlineHere(current, spot, src, tag))) {
      reopens = true;
      opened = true;
      return;
    }
    if (reopen === "block") rememberAcrossReload(PENDING_KEY, live.file, current.id);
    else sessionStorage.setItem(INLINE_FOCUS_KEY, JSON.stringify({ src, at: Date.now() }));
    reopens = true;
    markStale();
    finish(false);
  } finally {
    writing = false;
    if (!reopens) giveBack(current);
    // Opened here: what was typed meanwhile goes to it, now that another write may start.
    else if (opened) { const keys = stopCollecting(); if (keys.length > 0) void replay(keys); }
  }
};

/** Put a mark at the caret, or one at each end of the selection; false when the selection leaves the element's own text. */
const markSelection = (current: Session): boolean => {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  const { startContainer, startOffset, endContainer, endOffset, collapsed } = range;
  const own = (node: Node): node is Text => isOwnText(current, node);
  // A caret inside an atom (Firefox's End puts it in a link or formula that ends the paragraph) goes beside it.
  const atom = collapsed ? current.locked.find((a) => a.contains(startContainer)) : undefined;
  const holder = atom?.parentNode;
  if (atom !== undefined && holder instanceof HTMLElement) {
    const index = [...holder.childNodes].indexOf(atom);
    // Before the atom when nothing of it comes before the caret, else after it.
    const head = document.createRange();
    head.setStart(atom, 0);
    head.setEnd(startContainer, startOffset);
    const before = head.toString() === "";
    holder.insertBefore(document.createTextNode(MARK), holder.childNodes[before ? index : index + 1] ?? null);
    return true;
  }
  // A caret between two atoms, or after the last, sits in the element or a scope itself: give it a text node to hold the mark.
  if (collapsed && startContainer instanceof HTMLElement && scopesOf(current).includes(startContainer)) {
    startContainer.insertBefore(document.createTextNode(MARK), startContainer.childNodes[startOffset] ?? null);
    return true;
  }
  if (!own(startContainer) || !own(endContainer)) return false;
  // The end first: a mark inserted there leaves the start's offset where it was.
  endContainer.insertData(endOffset, MARK);
  if (!collapsed) startContainer.insertData(startOffset, MARK);
  return true;
};

/** Where the caret goes in the block opened after a typing rewrite: after this many characters of its text. */
const CARET_KEY = "dev-text-caret";

/**
 * The blocks Enter splits and Backspace merges (typing.ts TEXT_BLOCKS); Tab and Shift+Tab nest list items. Not a
 * loose run: it has no command to cut in two, and text straight in it would not parse.
 */
const TYPING_BLOCKS = `p:not(${LOOSE_PARAGRAPH}), li`;

/** Characters of `el`'s text before the caret (atoms count with their text, as the page shows them). */
const charsBeforeCaret = (el: HTMLElement): number | null => {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return null;
  const range = document.createRange();
  range.setStart(el, 0);
  range.setEnd(selection.anchorNode ?? el, selection.anchorOffset);
  return range.toString().length;
};

/** Put the caret after `chars` characters of `el`'s text; one landing inside an atom goes after the atom. */
const placeCaret = (el: HTMLElement, chars: number): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = chars;
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
    if (left <= node.length) {
      const atom = node.parentElement?.closest("[contenteditable='false']");
      const range = document.createRange();
      if (atom != null && el.contains(atom)) range.setStartAfter(atom);
      else range.setStart(node, left);
      range.collapse(true);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      return;
    }
    left -= node.length;
  }
};

/** The text nodes under `el`, in order, scopes' included: marks only ever go into these or `el`'s own. */
const textsOf = (el: HTMLElement): Text[] => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) out.push(node as Text);
  return out;
};

/** Take out every mark left in the element's own text. */
const unmark = (el: HTMLElement): void => {
  // deleteData, not a reassigned `data`: a live Range over the marks (markedRange) keeps its place.
  for (const node of textsOf(el)) {
    for (let at = node.data.lastIndexOf(MARK); at !== -1; at = node.data.lastIndexOf(MARK)) node.deleteData(at, MARK.length);
  }
};

/** The text from the first caret mark to the last, marks included (once unmarked: what was selected, or the caret); null without marks. */
const markedRange = (el: HTMLElement): Range | null => {
  const marked = textsOf(el).filter((n) => n.data.includes(MARK));
  const first = marked[0];
  const last = marked.at(-1);
  if (first === undefined || last === undefined) return null;
  const range = document.createRange();
  range.setStart(first, first.data.indexOf(MARK));
  range.setEnd(last, last.data.lastIndexOf(MARK) + MARK.length);
  return range;
};

/** A formula editor's field, once one has the focus; null after `frames` animation frames without one. */
const formulaFieldFocused = async (frames = 120): Promise<Element | null> => {
  for (let i = 0; i < frames; i += 1) {
    const field = document.activeElement?.closest("math-field, textarea.dev-source-text") ?? null;
    if (field !== null) return field;
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  return null;
};

/** The text kinds the \\ menu and the wrap keys write, by their markup: opened for typing at once (openInlineHere). */
const INLINE_TAG = /^\\(em|strong|code)\{\|\}$/;

/**
 * Draw the element an inline insertion wrote at `spot` (what was selected, or
 * the caret) and open it for typing at once, as a formula opens (TASK-1.33.3):
 * the paragraph closes without waiting for the rebuild, and the new element
 * takes its span from the write. Only around plain text: a selection holding an
 * atom (a formula, a link) would need that atom's span inside the new element
 * too, so it is left to the rebuild.
 */
const openInlineHere = async (current: Session, spot: Range, src: string, tag: string): Promise<boolean> => {
  if (spot.cloneContents().querySelector("*") !== null) return false;
  const el = document.createElement(tag);
  el.dataset["src"] = src;
  el.append(spot.extractContents());
  spot.insertNode(el);
  current.el.normalize();
  // The paragraph opens again around it, the new element a scope of it, with the caret at the new element's end.
  finish(false);
  await start(current.el);
  if (!current.el.classList.contains("dev-text-editing")) return false;
  caretAtEndOf(el);
  return true;
};

/** Collapse the caret at the end of `el`'s text, inside it (an empty element gets a text node to hold it). */
const caretAtEndOf = (el: HTMLElement): void => {
  // An empty inline element has no box for the caret: typing would land beside it.
  if (el.textContent === "") el.append(document.createTextNode(HOLD));
  const text = textsOf(el).at(-1)!;
  window.getSelection()?.collapse(text, text.length);
};

/**
 * Take every caret holder out of the session's text, keeping the caret where
 * it is: a holder left behind would be an invisible step for the arrow keys.
 */
const clearHolds = (current: Session): void => {
  const selection = window.getSelection();
  const caretNode = selection?.anchorNode ?? null;
  let caretOffset = selection?.anchorOffset ?? 0;
  for (const text of textsOf(current.el)) {
    for (let at = text.data.lastIndexOf(HOLD); at !== -1; at = text.data.lastIndexOf(HOLD, at - 1)) {
      text.deleteData(at, HOLD.length);
      if (text === caretNode && at < caretOffset) caretOffset -= HOLD.length;
      if (at === 0) break;
    }
  }
  if (caretNode !== null && selection?.isCollapsed === true) selection.collapse(caretNode, Math.min(caretOffset, caretNode.nodeType === Node.TEXT_NODE ? (caretNode as Text).length : caretOffset));
};

/**
 * Put the caret on one side of an edge of `scope`: just inside or just outside
 * its start or end. Inside and outside an edge are one point in the page's
 * text, and a browser types into whichever element it prefers there; a caret
 * holder (a zero-width space, never written) on the inner or outer side makes
 * the point one side's alone.
 */
const caretAtEdge = (current: Session, scope: HTMLElement, edge: "start" | "end", side: "inside" | "outside"): void => {
  clearHolds(current);
  if (side === "inside") holdInside(scope, edge); else holdOutside(scope, edge);
};

/** A holder just inside `scope`'s start or end, the caret on its inner side. */
const holdInside = (scope: HTMLElement, edge: "start" | "end"): void => {
  const selection = window.getSelection();
  const child = edge === "start" ? scope.firstChild : scope.lastChild;
  const text = child instanceof Text ? child : document.createTextNode("");
  if (text !== child) { if (edge === "start") scope.prepend(text); else scope.append(text); }
  if (edge === "start") { text.insertData(0, HOLD); selection?.collapse(text, HOLD.length); return; }
  text.appendData(HOLD);
  selection?.collapse(text, text.length - HOLD.length);
};

/** A holder just outside `scope`'s start or end, the caret on its outer side. */
const holdOutside = (scope: HTMLElement, edge: "start" | "end"): void => {
  const selection = window.getSelection();
  const sibling = edge === "start" ? scope.previousSibling : scope.nextSibling;
  const text = sibling instanceof Text ? sibling : document.createTextNode("");
  if (text !== sibling) scope.parentNode?.insertBefore(text, edge === "start" ? scope : scope.nextSibling);
  // Source white space beside the holder (a line break and indent) is one space on the page: made one
  // here, as the save reads it the same (rewriteGap keeps the source's bytes for it). Chromium deleted a
  // run of it outright when text was typed between the holder and it (2026-12-02).
  text.data = edge === "start" ? text.data.replace(/\s+$/, " ") : text.data.replace(/^\s+/, " ");
  if (edge === "start") { text.appendData(HOLD); selection?.collapse(text, text.length - HOLD.length); return; }
  text.insertData(0, HOLD);
  selection?.collapse(text, HOLD.length);
};

/** The page text from `a` to `b` without caret holders: empty when nothing visible lies between. */
const textBetween = (a: Range, b: Range, startAtEnd: boolean): string => {
  const range = document.createRange();
  if (startAtEnd) range.setStart(a.endContainer, a.endOffset); else range.setStart(a.startContainer, a.startOffset);
  range.setEnd(b.startContainer, b.startOffset);
  return range.toString().replaceAll(HOLD, "");
};

/**
 * ArrowLeft or ArrowRight next to an edge of a scope. The caret steps between
 * the inner and the outer side of an edge before it moves on, so every edge
 * has a stop on each side; and a step that lands on an edge lands on the side
 * it came from, placed here, since the browser would pick a side of its own.
 * True when it moved the caret here.
 */
const arrowAtEdge = (current: Session, event: KeyboardEvent): boolean => {
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false;
  const right = event.key === "ArrowRight";
  if (!right && event.key !== "ArrowLeft") return false;
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) return false;
  const caret = selection.getRangeAt(0);
  const scope = scopeAt(current, caret.startContainer);
  if (scope === null) return false;
  if (stepAtOwnEdge(current, scope, caret, right) || stepAtChildEdge(current, scope, caret, right)) return true;
  // Nothing on the page ahead in the block: the caret stays put, holder and all. Left to the browser, the
  // holder went and the caret with it: Chromium typed back into an \\em that ends its paragraph, Firefox
  // jumped to the paragraph's start (2026-12-03).
  if (atBlockEdge(current, caret, right)) return true;
  // Moving on: a holder left in the way would be an invisible extra step.
  clearHolds(current);
  return false;
};

/**
 * Enter: inside an \\em, \\strong or \\code it steps out of it, so typing goes on after it (on a phone, the
 * only way past one that ends its block); in a paragraph or list item it splits it; elsewhere it saves.
 */
const enter = (current: Session): void => {
  const scope = scopeAt(current, window.getSelection()?.anchorNode ?? null);
  if (scope !== null && scope !== current.el) caretAtEdge(current, scope, "end", "outside");
  else if (current.el.matches(TYPING_BLOCKS)) void splitAtCaret(current);
  else commit();
};

/**
 * True when no visible character lies between the caret and the block's end
 * (or start): source white space there is not drawn, a typed no-break space is.
 */
const atBlockEdge = (current: Session, caret: Range, right: boolean): boolean => {
  const whole = document.createRange();
  whole.selectNodeContents(current.el);
  const between = right ? textBetween(caret, endOf(whole), false) : textBetween(startOf(whole), caret, false);
  return between.replaceAll(/[ \t\n\r]/g, "") === "";
};

/** Characters (code points, holders left out) between two points. */
const charsBetween = (a: Range, b: Range): number => [...textBetween(a, b, false)].length;

/** Inside a scope: at its edge, out; one character from it, onto its inner side. */
const stepAtOwnEdge = (current: Session, scope: HTMLElement, caret: Range, right: boolean): boolean => {
  if (scope === current.el) return false;
  const whole = document.createRange();
  whole.selectNodeContents(scope);
  const rest = right ? charsBetween(caret, endOf(whole)) : charsBetween(startOf(whole), caret);
  if (rest > 1) return false;
  caretAtEdge(current, scope, right ? "end" : "start", rest === 0 ? "outside" : "inside");
  return true;
};

/** Before (or after) a child scope: at its edge, in; one character from it, onto its outer side. */
const stepAtChildEdge = (current: Session, scope: HTMLElement, caret: Range, right: boolean): boolean => {
  const scopes = scopesOf(current);
  for (const child of [...scope.children].filter((c): c is HTMLElement => c instanceof HTMLElement && scopes.includes(c))) {
    const box = document.createRange();
    box.selectNode(child);
    const ahead = right ? box.compareBoundaryPoints(Range.START_TO_START, caret) >= 0 : box.compareBoundaryPoints(Range.END_TO_END, caret) <= 0;
    if (!ahead) continue;
    const gap = right ? charsBetween(caret, startOf(box)) : charsBetween(endOf(box), caret);
    if (gap > 1) continue;
    caretAtEdge(current, child, right ? "start" : "end", gap === 0 ? "inside" : "outside");
    return true;
  }
  return false;
};

const startOf = (r: Range): Range => { const c = r.cloneRange(); c.collapse(true); return c; };
const endOf = (r: Range): Range => { const c = r.cloneRange(); c.collapse(false); return c; };

/** Mark the innermost scope the caret is in (an \\em inside a \\strong marks the \\em), so its extent shows while typing. */
const markCaretScope = (current: Session): void => {
  const scope = scopeAt(current, window.getSelection()?.anchorNode ?? null);
  for (const s of scopesOf(current)) {
    const on = s === scope && s !== current.el;
    if ((s.dataset["caretScope"] !== undefined) === on) continue;
    if (on) s.dataset["caretScope"] = ""; else delete s.dataset["caretScope"];
  }
};

/**
 * Draw a just-written link at `spot`, showing `shown` until the rebuild gives it
 * its tree's title, and open the paragraph again with the caret after it.
 */
const openAfterLink = async (current: Session, spot: Range, src: string, shown: string): Promise<boolean> => {
  const link = document.createElement("a");
  link.className = "link local";
  link.dataset["src"] = src;
  link.textContent = shown;
  spot.deleteContents();
  spot.insertNode(link);
  current.el.normalize();
  finish(false);
  await start(current.el);
  if (!current.el.classList.contains("dev-text-editing")) return false;
  const caret = document.createRange();
  caret.setStartAfter(link);
  caret.collapse(true);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(caret);
  return true;
};

/**
 * A paragraph whose formula is being edited (TASK-1.42): it keeps its outline,
 * and opens again when that formula's editor closes. After Enter or Escape the
 * caret goes after the formula; after a click or tap that took the focus, only
 * one inside the same paragraph reopens it, with the caret there.
 */
let held: { readonly el: HTMLElement; host: HTMLElement; pointer: { readonly x: number; readonly y: number } | null } | null = null;

const hold = (el: HTMLElement, host: HTMLElement): void => {
  release();
  held = { el, host, pointer: null };
  el.classList.add("dev-text-held");
};

const release = (): void => {
  held?.el.classList.remove("dev-text-held");
  held = null;
};

const reopenHeld = async (host: HTMLElement, by: FormulaClosed["by"]): Promise<void> => {
  const h = held;
  if (h === null || h.host !== host) return;
  release();
  if (session !== null || !h.el.isConnected) return;
  if (by === "blur" && h.pointer === null) return;
  if (!await start(h.el)) return;
  if (h.pointer !== null) {
    const chars = charsAtPoint(h.el, h.pointer.x, h.pointer.y);
    if (chars !== null) placeCaret(h.el, chars);
    return;
  }
  const caret = document.createRange();
  caret.setStartAfter(host);
  caret.collapse(true);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(caret);
};

/**
 * The formula of the open (or held) paragraph under a point. Chromium hit-tests a click on a formula in an
 * editable paragraph to the paragraph itself (seen 2026-12-02), so the event's target cannot be relied on.
 */
const formulaAt = (x: number, y: number): HTMLElement | null => {
  const el = session?.el ?? held?.el;
  if (el === undefined) return null;
  for (const host of el.querySelectorAll<HTMLElement>("span.tex-src[data-src]")) {
    if ([...host.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return host;
  }
  return null;
};

/** Edit a formula of the open paragraph: its text is written first, then the paragraph waits for the formula. */
const editFormulaIn = async (current: Session, host: HTMLElement): Promise<void> => {
  if (!await saveText(current)) return;
  // Let go of the focus first, as openFormulaHere does: Firefox moves it off an element whose contenteditable
  // is taken away (finish) a moment later, which landed after the formula field took it (1 run in 20, 2026-12-02).
  current.el.blur();
  finish(false);
  hold(current.el, host);
  if (!await openInEditor(host)) release();
};

/**
 * A formula just written into the paragraph, opened in the formula editor at
 * once rather than after the rebuild: a stand-in `span.tex-src` naming the
 * formula's new span takes the caret's place (the write shifted every other
 * span, so the page is not stale), the paragraph's session ends, and the
 * formula editor opens on the stand-in, with what was typed meanwhile. False
 * when no editor took it: the caller then reopens it after the rebuild.
 */
const openFormulaHere = async (current: Session, spot: Range, src: string): Promise<boolean> => {
  const stand = document.createElement("span");
  stand.className = "tex-src";
  stand.dataset["src"] = src;
  stand.dataset["display"] = "inline";
  spot.deleteContents();
  spot.insertNode(stand);
  current.el.normalize();
  // Let go of the focus first: Firefox moves it off an element whose contenteditable is taken away
  // (finish) a moment later, which could land after the formula field took it.
  current.el.blur();
  finish(false);
  hold(current.el, stand);
  if (!await openInEditor(stand)) { release(); return false; }
  await formulaFieldFocused();
  typeIntoFocused(stopCollecting());
  return true;
};

/** Printable keys typed while a write was on its way, put into the field that now has the focus (a formula's visual or source field). */
const typeIntoFocused = (keys: readonly string[]): void => {
  const text = keys.filter((k) => k.length === 1).join("");
  const field = document.activeElement;
  if (text === "" || field === null) return;
  if (field instanceof HTMLTextAreaElement) {
    field.setRangeText(text, field.selectionStart, field.selectionEnd, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  const insert: unknown = (field as unknown as { insert?: unknown }).insert;
  if (typeof insert === "function") (insert as (s: string) => void).call(field, text);
};

// ---- keys typed while a rewrite is on its way

/**
 * Keys pressed between a rewrite (a split, Tab, an insertion) and the reopening of
 * the block it names: the old editor is about to go, so they are kept here, in
 * order, and replayed into the reopened block. Kept in sessionStorage, since the
 * rebuild may reload the page; dropped when no reopening comes within the time.
 */
const TYPEAHEAD_KEY = "dev-text-typeahead";
const TYPEAHEAD_MS = 10_000;
/** The keys replayed: characters, and these. Anything else pressed meanwhile (shortcuts, selecting with Shift) is dropped. */
const REPLAYED = new Set(["Enter", "Shift+Enter", "Tab", "Shift+Tab", "Backspace", "Escape", "Home", "End", "ArrowLeft", "ArrowRight"]);

const typeahead = (): { readonly at: number; readonly keys: readonly string[] } | null => {
  const raw = sessionStorage.getItem(TYPEAHEAD_KEY);
  if (raw === null) return null;
  const kept = JSON.parse(raw) as { at: number; keys: string[] };
  if (Date.now() - kept.at > TYPEAHEAD_MS) { sessionStorage.removeItem(TYPEAHEAD_KEY); return null; }
  return kept;
};
/** Ends a hold that no reopening came for: the deadline counts from the hold's start, never from the latest key. */
let holdTimer: ReturnType<typeof setTimeout> | null = null;

/** Start keeping keys (with `keys` already waiting, the rest of a replay). */
const collectKeys = (keys: readonly string[] = []): void => {
  sessionStorage.setItem(TYPEAHEAD_KEY, JSON.stringify({ at: Date.now(), keys }));
  if (holdTimer !== null) clearTimeout(holdTimer);
  holdTimer = setTimeout(() => { holdTimer = null; stopCollecting(); }, TYPEAHEAD_MS);
};

/** Add a key to the hold, keeping its start. */
const holdKey = (key: string): void => {
  const kept = typeahead();
  if (kept !== null) sessionStorage.setItem(TYPEAHEAD_KEY, JSON.stringify({ at: kept.at, keys: [...kept.keys, key] }));
};

/**
 * The person opened another block themselves: they have moved on from the one a
 * rewrite was going to reopen, so that reopening and the keys held for it are dropped.
 */
const dropPendingReopen = (): void => {
  stopCollecting();
  for (const key of [PENDING_KEY, CARET_KEY, INLINE_FOCUS_KEY]) sessionStorage.removeItem(key);
};
const stopCollecting = (): readonly string[] => {
  const kept = typeahead();
  sessionStorage.removeItem(TYPEAHEAD_KEY);
  if (holdTimer !== null) { clearTimeout(holdTimer); holdTimer = null; }
  return kept?.keys ?? [];
};
/** A key event as the replay names it, or null for one it does not replay. */
const keyName = (event: KeyboardEvent): string | null => {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key.length === 1) return event.key;
  const name = `${event.shiftKey ? "Shift+" : ""}${event.key}`;
  return REPLAYED.has(name) ? name : (REPLAYED.has(event.key) ? event.key : null);
};

/** Put `text` at the caret in the session's own text. */
const typeAtCaret = (current: Session, text: string): void => {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  // In the text, not after it: what reads the caret (a link or prefix being typed) looks in its text node, and joining the text nodes keeps it there.
  selection.collapse(node, node.length);
  current.el.normalize();
};

/** Delete the character (or atom) before the caret, as Backspace typed live does: the browser's own step back, wherever the caret sits (a replayed End leaves it between nodes). */
const deleteBackward = (el: HTMLElement): void => {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) return;
  const { anchorNode, anchorOffset } = selection;
  selection.modify("extend", "backward", "character");
  // At the block's start the step would leave it: nothing to delete.
  if (!selection.isCollapsed && el.contains(selection.focusNode)) {
    selection.deleteFromDocument();
    return;
  }
  if (anchorNode !== null) selection.collapse(anchorNode, anchorOffset);
};

/** Stop keeping keys; replay those kept into `current` when it is still the open editor (the rewrite was refused). */
const giveBack = (current: Session): void => {
  const keys = stopCollecting();
  if (keys.length > 0 && session === current) void replay(keys);
};

/** Replay keys typed during a rewrite into the block it reopened; a key that rewrites again takes the rest along to the next block. */
/**
 * Replay one key into `current`: "next" to go on with the next key, "done" when
 * the key ended the session (a save, Escape, or a rewrite that took `rest` along).
 */
const replayKey = async (current: Session, key: string, rest: readonly string[]): Promise<"next" | "done"> => {
  const typing = current.el.matches(TYPING_BLOCKS);
  /**
   * A rewrite with `rest` kept for the block it reopens. One refused before it
   * wrote (a split the page itself refuses) left this session open: the rest
   * goes back to it, rather than staying held and taking every key pressed
   * after it until the hold runs out.
   */
  const rewrite = async (run: () => Promise<void>): Promise<"done"> => {
    collectKeys(rest);
    await run();
    if (session === current && !writing) giveBack(current);
    return "done";
  };
  switch (key) {
    // At the element's own edges, never inside an atom that starts or ends it (a link, a formula).
    case "Home": { window.getSelection()?.collapse(current.el, 0); return "next"; }
    case "End": { caretToTextEnd(current.el); return "next"; }
    // A character along, as the arrow typed live moves it (the browser's own step, so atoms count as it counts them).
    case "ArrowLeft":
    case "ArrowRight": {
      if (key === "ArrowRight" && caretBeforeList(current.el)) return "next";
      window.getSelection()?.modify("move", key === "ArrowLeft" ? "backward" : "forward", "character");
      return "next";
    }
    case "Backspace": {
      if (!typing || !caretAtStart(current) || current.el.previousElementSibling?.tagName !== current.el.tagName) { deleteBackward(current.el); return "next"; }
      return await rewrite(async () => { await mergeBackward(current); });
    }
    case "Enter": {
      if (!typing) { commit(); return "done"; }
      // As Enter typed live: on a backslash prefix or a link being typed it takes the list's first row, else it splits.
      return await rewrite(async () => {
        if (prefixAtCaret(current) !== null) { await enterOnPrefix(); return; }
        await (linkAtCaret(current) === null ? splitAtCaret(current) : enterOnLink());
      });
    }
    case "Tab":
    case "Shift+Tab": {
      if (!current.el.matches("li")) return "next";
      return await rewrite(async () => { await rewriteBlock(current, key === "Tab" ? "indent" : "outdent", charsBeforeCaret(current.el) ?? 0); });
    }
    case "Shift+Enter": { commit(); return "done"; }
    case "Escape": { finish(true); return "done"; }
    default: { return "next"; }
  }
};

const replay = async (keys: readonly string[]): Promise<void> => {
  for (const [i, key] of keys.entries()) {
    const current = session;
    if (current === null) return;
    if (key.length === 1) { typeAtCaret(current, key); continue; }
    if (await replayKey(current, key, keys.slice(i + 1)) === "done") return;
  }
  // Text put in without input events: the menu a `\` or `[[` typed live would show.
  if (session !== null) void updateMenu();
};

type TypingOp = "split" | "merge" | "indent" | "outdent";

/** The page changed as `op` changed the file (typing-page.ts); false, with nothing changed, when it is not as the rewrite expects. */
const reshape = (op: TypingOp, el: HTMLElement, cut: Range | undefined): boolean => {
  switch (op) {
    case "split": { return cut !== undefined && splitElement(el, cut); }
    case "merge": { return mergeElement(el); }
    case "indent": { return indentItem(el); }
    case "outdent": { return outdentItem(el); }
  }
};

/**
 * Follow a written rewrite on the page itself (TASK-1.33.1): the elements change
 * as the file did, take their spans from the answer's view, and the block it
 * names opens with the caret after `caret` characters (the keys typed meanwhile
 * are replayed into it once the rewrite is over). False when that could not be
 * done: the page is then left to the rebuild.
 */
const followLive = async (current: Session, op: TypingOp, before: ViewFile, answer: { readonly focus: string; readonly view: ViewFile; readonly edit: SpanEdit }, caret: number, cut: Range | undefined): Promise<boolean> => {
  // Why the page was left to the rebuild, for the console: a fallback is otherwise silent.
  const declined = (why: string): false => { console.debug(`[dev] ${op} left to the rebuild: ${why}`); return false; };
  markRegion(answer.edit, before);
  if (!reshape(op, current.el, cut)) { clearMarks(); return declined("the page is not as the rewrite expects"); }
  if (!respan(answer.edit, answer.view)) return declined("the page's elements do not pair with the new view");
  setView(answer.edit.file, answer.view);
  const node = findById(answer.view, answer.focus);
  const el = node === undefined ? null : elementOf(answer.edit.file, node);
  if (el === null) return declined(`no element for ${answer.focus}`);
  el.scrollIntoView({ block: "nearest" });
  await start(el);
  if (!el.classList.contains("dev-text-editing")) return declined("the editor did not open on it");
  if (caret > 0) placeCaret(el, caret); else window.getSelection()?.collapse(el, 0);
  return true;
};

/**
 * Save the text, then ask for a typing rewrite of this block (/__dev/ast-typing):
 * the block the rewrite names opens, its caret after `caret` characters, on the
 * page as it is (followLive), else on the page the rebuild brings. `cut` is the
 * caret a split cuts at.
 */
const rewriteBlock = async (current: Session, op: TypingOp, caret: number, at?: number, cut?: Range): Promise<void> => {
  if (writing) return;
  writing = true;
  // From here the editor is on its way out: what is typed waits for the block that reopens (a replay's rest is already kept).
  if (typeahead() === null) collectKeys();
  let reopens = false;
  let live = false;
  try {
    if (!(await saveText(current))) return;
    const view = await viewOf(current.span.file);
    if (view === null) { fail(current.el, "Not changed: this file's tree could not be loaded."); return; }
    const response = await fetch(`/__dev/ast-typing?file=${encodeURIComponent(current.span.file)}`, {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify({ digest: view.digest, op, id: current.id, ...(at === undefined ? {} : { at }) }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    const body = (response.ok ? JSON.parse(text) : { reason: (JSON.parse(text) as { reason?: string }).reason ?? text }) as { focus?: string | null; reason?: string; view?: ViewFile; edit?: SpanEdit };
    if (!response.ok) { fail(current.el, `Not done (${op}): ${body.reason ?? response.status}.`); return; }
    if (typeof body.focus === "string" && body.view !== undefined && body.edit !== undefined) {
      finish(false);
      reopens = true;
      live = await followLive(current, op, view, { focus: body.focus, view: body.view, edit: body.edit }, caret, cut);
      if (live) return;
    }
    if (typeof body.focus === "string") {
      rememberAcrossReload(PENDING_KEY, current.span.file, body.focus);
      sessionStorage.setItem(CARET_KEY, String(caret));
      reopens = true;
    }
    markStale();
    finish(false);
  } catch (error) {
    fail(current.el, `Not done (${op}): the request failed.`, error instanceof Error ? error.message : String(error));
  } finally {
    writing = false;
    // Refused, or nothing to reopen: the keys kept meanwhile go to the editor still open, if one is.
    if (!reopens) giveBack(current);
    // Reopened here: they go to the block it opened, now that another rewrite may start.
    else if (live) { const keys = stopCollecting(); if (keys.length > 0) void replay(keys); }
  }
};

/** Enter: split the block at the caret (a selection is deleted first); the second half opens with the caret at its start. */
const splitAtCaret = async (current: Session): Promise<void> => {
  const selection = window.getSelection();
  if (selection !== null && selection.rangeCount > 0 && !selection.isCollapsed) selection.getRangeAt(0).deleteContents();
  const scope = scopeAt(current, window.getSelection()?.anchorNode ?? null);
  // Splitting inside an \em would cut its markup in two.
  if (scope !== null && scope !== current.el) { fail(current.el, `Not split: the caret is inside a \\${scope.tagName.toLowerCase()}; move it out first.`); return; }
  if (!markSelection(current)) { fail(current.el, "Not split: put the caret in the text itself, outside formulas and other markup."); return; }
  const edit = bodyNow(current);
  // Collapsed on the caret once the marks are out: where the page's element is cut.
  const cut = markedRange(current.el) ?? undefined;
  unmark(current.el);
  if (!edit.ok) { fail(current.el, `Not split: ${edit.reason}.`); return; }
  const index = edit.body.indexOf(MARK);
  const live = spanOf(current.el) ?? current.span;
  const at = live.start + current.body.start + new TextEncoder().encode(edit.body.slice(0, index)).length;
  await rewriteBlock(current, "split", 0, at, cut);
};

/**
 * Escape with the focus outside an editor that stayed open (Tab out of a
 * paragraph whose save was refused) still ends it, unless the focus is in
 * another field, which takes Escape itself.
 */
const escapeFromOutside = (event: KeyboardEvent): void => {
  if (event.key !== "Escape") return;
  const field = event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") !== null;
  if (field) return;
  event.preventDefault();
  finish(true);
};

/**
 * Whether the caret is at the very start of the block, before any text or atom.
 * Only collapsible white space before it (a block written `\p{` then a line
 * break and indentation) still counts as the start: none of it shows.
 */
const caretAtStart = (current: Session): boolean => {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) return false;
  const before = document.createRange();
  before.setStart(current.el, 0);
  before.setEnd(selection.anchorNode ?? current.el, selection.anchorOffset);
  return /^[ \t\n\r]*$/.test(before.toString()) && before.cloneContents().querySelector("[data-src]") === null;
};

/**
 * Keys the open editor takes over from the browser: its formatting keys (bold,
 * italic, underline), whose markup the write would drop, do nothing; in an item
 * that holds a nested list, End goes to the end of the item's own text and
 * ArrowRight stops there, rather than past it into the list.
 */
const swallowed = (event: KeyboardEvent, el: HTMLElement): boolean => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && ["b", "i", "u"].includes(event.key.toLowerCase())) return true;
  // End in an item that holds a list: the end of its own text, not past the white space before the list.
  if (event.key === "End" && !event.shiftKey && trailingList(el) !== null) { caretToTextEnd(el); return true; }
  return event.key === "ArrowRight" && !event.shiftKey && caretBeforeList(el);
};

/** Whether `event` is a plain Backspace at the start of `current`, with a block of its kind before it to join. */
const mergesHere = (event: KeyboardEvent, current: Session): boolean =>
  event.key === "Backspace" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey
  && caretAtStart(current) && current.el.previousElementSibling?.tagName === current.el.tagName;

/** Backspace at the start: join this block to the one before, the caret where they meet. */
const mergeBackward = async (current: Session): Promise<void> => {
  const previous = current.el.previousElementSibling;
  const caret = previous === null ? 0 : (previous.textContent ?? "").trimEnd().length;
  await rewriteBlock(current, "merge", caret);
};

const insertInline = async (current: Session, name: string): Promise<void> => {
  const item = INLINE.find((i) => i.name === name);
  if (item === undefined) return;
  if (!markSelection(current)) { fail(current.el, "Not inserted: put the caret in the text itself, outside formulas and other markup."); return; }
  await writeInline(current, item.source);
};

/** After the reload an inline insertion caused: open the element it made in its editor. */
const openInlinePending = async (): Promise<void> => {
  const raw = sessionStorage.getItem(INLINE_FOCUS_KEY);
  if (raw === null || session !== null) return;
  sessionStorage.removeItem(INLINE_FOCUS_KEY);
  const kept = JSON.parse(raw) as { src?: unknown; at?: unknown };
  if (typeof kept.src !== "string" || typeof kept.at !== "number" || Date.now() - kept.at > 60_000) return;
  const el = [...document.querySelectorAll<HTMLElement>("[data-src]")].find((e) => e.dataset["src"] === kept.src);
  if (el === undefined) return;
  el.scrollIntoView({ block: "nearest" });
  await openInEditor(el);
  const keys = stopCollecting();
  if (keys.length > 0 && el.classList.contains("dev-text-editing")) await replay(keys);
};

/** A menu row chosen: a tree when the menu lists trees, else the insertion of that name. */
const chooseKey = async (key: string): Promise<void> => {
  const current = session;
  if (current === null) return;
  if (menuShows === "trees") { await chooseTree(current, key); return; }
  const fetched = await (current.insertions ?? Promise.resolve([]));
  const insertion = [...INLINE, ...(typeof fetched === "string" ? [] : fetched)].find((i) => i.name === key);
  if (insertion !== undefined) await insertChosen(insertion);
};

/** What opens a macro's form for a block macro chosen in the \\ menu: insert.ts's, set when it starts (it imports this module). */
let macroForm: ((el: HTMLElement, insertion: Insertion) => void) | null = null;

export const setMacroForm = (open: (el: HTMLElement, insertion: Insertion) => void): void => { macroForm = open; };

/** A macro with arguments chosen in the \\ menu: the text is saved and the editor closed, and the macro's form opens under the block. */
const chooseMacro = async (current: Session, insertion: Insertion): Promise<void> => {
  if (macroForm === null) return;
  writing = true;
  try {
    if (!(await saveText(current))) return;
  } finally {
    writing = false;
  }
  finish(false);
  macroForm(current.el, insertion);
};

const insertChosen = async (insertion: Insertion): Promise<void> => {
  const current = session;
  if (current === null || writing) return;
  menu?.hide();
  prefixAtCaret(current)?.range.deleteContents();
  if (INLINE.some((i) => i.name === insertion.name && i.targetId === insertion.targetId)) { await insertInline(current, insertion.name); return; }
  if (insertion.name === "transclude") {
    // The tree comes next: the same list a link offers, after the braces.
    const selection = window.getSelection();
    const caret = selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
    if (caret === null) return;
    const opener = document.createTextNode(String.raw`\transclude{`);
    caret.insertNode(opener);
    selection!.collapse(opener, opener.length);
    current.el.normalize();
    await updateMenu();
    return;
  }
  if (insertion.takes === "args") { await chooseMacro(current, insertion); return; }
  await insertBlock(current, "/__dev/ast-insert", { name: insertion.name }, `\\${insertion.name}`);
};

/**
 * Draw a block the \\ menu inserted after this one and open the element the
 * write names in it, at once (TASK-1.33.2): the page gets the block's empty
 * elements from the answer's view (draw-nodes.ts) with their spans
 * (respan.ts). False when that could not be done: it opens after the rebuild.
 */
const openInserted = async (current: Session, before: ViewFile, answer: { readonly focus: string; readonly view: ViewFile; readonly edit: SpanEdit }): Promise<boolean> => {
  const declined = (why: string): false => { console.debug(`[dev] insertion left to the rebuild: ${why}`); return false; };
  markRegion(answer.edit, before);
  const drawn = drawInsertedAfter(answer.view, answer.edit, current.id, current.el);
  if (drawn === null) { clearMarks(); return declined("it is not a block drawn here"); }
  if (!respan(answer.edit, answer.view)) { drawn.remove(); return declined("the page's elements do not pair with the new view"); }
  setView(answer.edit.file, answer.view);
  const node = findById(answer.view, answer.focus);
  const el = node === undefined ? null : elementOf(answer.edit.file, node);
  if (el === null) return declined(`no element for ${answer.focus}`);
  el.scrollIntoView({ block: "nearest" });
  await start(el);
  return el.classList.contains("dev-text-editing") || declined("the editor did not open on it");
};

/**
 * Save the text, then ask `route` to write an element after this block: `extra` names
 * it ({ name, arg? } for /__dev/ast-insert, { input } for /__dev/new-tree). The page
 * reloads with it; an element the route names as `focus` opens for typing there.
 */
const insertBlock = async (current: Session, route: string, extra: Readonly<Record<string, string>>, what: string): Promise<void> => {
  writing = true;
  if (typeahead() === null) collectKeys();
  let reopens = false;
  let opened = false;
  try {
    if (!(await saveText(current))) return;
    // The text write changed the file: the insertion names its new digest.
    const view = await viewOf(current.span.file);
    if (view === null) { fail(current.el, "Not inserted: this file's tree could not be loaded."); return; }
    const response = await fetch(`${route}?file=${encodeURIComponent(current.span.file)}`, {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify({ digest: view.digest, id: current.id, ...extra }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    const body = (response.ok ? JSON.parse(text) : { reason: (JSON.parse(text) as { reason?: string }).reason ?? text }) as { focus?: string | null; reason?: string; view?: ViewFile; edit?: SpanEdit };
    if (!response.ok) { fail(current.el, `Not inserted (${what}): ${body.reason ?? response.status}.`); return; }
    if (typeof body.focus === "string" && body.view !== undefined && body.edit !== undefined) {
      finish(false);
      reopens = true;
      opened = await openInserted(current, view, { focus: body.focus, view: body.view, edit: body.edit });
      if (opened) return;
    }
    if (typeof body.focus === "string") { rememberAcrossReload(PENDING_KEY, current.span.file, body.focus); reopens = true; }
    markStale();
    finish(false);
    // The rebuild reloads the page with the new element; until then this page's spans are stale.
  } catch (error) {
    fail(current.el, "Not inserted: the request failed.", error instanceof Error ? error.message : String(error));
  } finally {
    writing = false;
    if (!reopens) giveBack(current);
    // Opened here: what was typed meanwhile goes to it, now that another write may start.
    else if (opened) { const keys = stopCollecting(); if (keys.length > 0) void replay(keys); }
  }
};

/**
 * Enter with a prefix before the caret: the prefix is never saved as text. It
 * waits for the list (Enter can come before it arrives), then inserts the
 * element named exactly, or the only one matching, or shows the menu when
 * several match. When none does, Enter saves, and the save says why a
 * backslash cannot be written.
 */
/**
 * Enter on a `[[` or `\\transclude{` being typed, before its list has arrived: wait
 * for the trees, then take the first row, as Enter would had the list shown (fast
 * typing otherwise fell through to a split, refused for the open bracket).
 */
const enterOnLink = async (): Promise<void> => {
  const current = session;
  if (current === null) return;
  current.trees ??= fetchTrees(current);
  const trees = await current.trees;
  const at = session === current ? linkAtCaret(current) : null;
  if (at === null) return;
  const first = typeof trees === "string" ? undefined : treeRows(trees, at.query, at.opener)[0];
  if (first === undefined) { await updateMenu(); return; }
  menuShows = "trees";
  await chooseTree(current, first.key);
};

/**
 * Enter on a backslash prefix or a link being typed, and Tab on a backslash prefix: handled (true) by
 * waiting for its list, not as a split, a save or the focus leaving. Tab is the \\ menu's other choose
 * key, and pressed before the menu has shown it would move the focus out and save `\imath` as text. On
 * a link, Tab still leaves (a link left open is refused with its reason).
 */
const enterOnTyped = (current: Session, event: KeyboardEvent): boolean => {
  if (event.shiftKey || (event.key !== "Enter" && event.key !== "Tab")) return false;
  if (prefixAtCaret(current) !== null) { void enterOnPrefix(); return true; }
  if (event.key === "Enter" && linkAtCaret(current) !== null) { void enterOnLink(); return true; }
  return false;
};

const enterOnPrefix = async (): Promise<void> => {
  const current = session;
  if (current === null) return;
  // Keys typed while the insertions arrive come after the choice, not into the prefix: kept from the Enter on.
  const collecting = typeahead() === null;
  if (collecting) collectKeys();
  // Whether the keys went on to an insertion, which hands them to what it opens.
  let handed = false;
  try {
    current.insertions ??= fetchInsertions(current);
    const fetched = await current.insertions;
    const prefix = session === current ? prefixAtCaret(current) : null;
    if (prefix === null) return;
    const typed = prefix.typed.toLowerCase();
    const matching = [...INLINE, ...(typeof fetched === "string" ? [] : fetched)].filter((i) => i.name.startsWith(typed));
    const chosen = matching.find((i) => i.name === typed) ?? (matching.length === 1 ? matching[0] : undefined);
    handed = chosen !== undefined && chosen.name !== "transclude";
    if (chosen !== undefined) await insertChosen(chosen);
    else if (matching.length > 1) await updateMenu();
    else commit();
  } finally {
    if (collecting && !handed) giveBack(current);
  }
};

/** After the reload an insertion caused: open the element it made for typing. */
const openPending = async (): Promise<void> => {
  const kept = await takeRemembered(PENDING_KEY);
  if (kept === null) return;
  // Another block is open (the person went on): the keys held for this one have nowhere to go.
  if (session !== null) { stopCollecting(); return; }
  kept.el.scrollIntoView({ block: "nearest" });
  await start(kept.el);
  const caret = Number(sessionStorage.getItem(CARET_KEY) ?? "0");
  sessionStorage.removeItem(CARET_KEY);
  if (caret > 0 && kept.el.classList.contains("dev-text-editing")) placeCaret(kept.el, caret);
  const keys = stopCollecting();
  if (keys.length > 0 && kept.el.classList.contains("dev-text-editing")) await replay(keys);
};

/**
 * How many characters of `el`'s text come before the point (`x`, `y`) in the viewport, as `placeCaret`
 * counts them; null when the point is not in `el`'s text, or the browser has no caretPositionFromPoint
 * (then the caret opens at the start, as it did before).
 */
const charsAtPoint = (el: HTMLElement, x: number, y: number): number | null => {
  const position = typeof document.caretPositionFromPoint === "function" ? document.caretPositionFromPoint(x, y) : null;
  if (position === null || !el.contains(position.offsetNode)) return null;
  const range = document.createRange();
  range.setStart(el, 0);
  range.setEnd(position.offsetNode, position.offset);
  return range.toString().length;
};

/**
 * Open `el` from a gesture with the caret at `chars` characters into its text (where it was clicked; the
 * start when null: TASK-1.38), keeping the keys typed while it opens (its source is read first) and typing
 * them in at that caret once it has: before, a key pressed right after the double-click reached no editor
 * and was lost (1 to 3 in 30 at no delay, TASK-1.37).
 */
const startHolding = async (el: HTMLElement, point: { readonly x: number; readonly y: number } | null = null): Promise<void> => {
  collectKeys();
  // An \em, \strong or \code opens its block, with the caret in it, unless the block cannot be edited here.
  const block = el.matches(BLOCK_ELEMENTS) ? null : el.parentElement?.closest<HTMLElement>(BLOCK_ELEMENTS) ?? null;
  const opened = block !== null && await start(block, true) ? block : el;
  if (opened === el && session?.el !== el) await start(el);
  // Nothing opened (another editor holds the block): the keys go on to the page, not held for an editor to come.
  if (session === null) { stopCollecting(); return; }
  const chars = point === null ? null : charsAtPoint(opened, point.x, point.y);
  if (chars !== null && session.el === opened) placeCaret(opened, chars);
  await replayHeldKeys();
};

/** Open `el`: an inline one opens its block with the caret at its end (a fresh \\em after a rebuild), else `el` itself. */
const openWithCaretIn = async (el: HTMLElement): Promise<void> => {
  const block = el.matches(BLOCK_ELEMENTS) ? null : el.parentElement?.closest<HTMLElement>(BLOCK_ELEMENTS) ?? null;
  if (block !== null && await start(block, true)) { caretAtEndOf(el); return; }
  await start(el);
};

/** Open `el` for editing; true when it opened. `quiet` shows no error when it cannot (the caller tries another element). */
const start = (el: HTMLElement, quiet = false): Promise<boolean> => whileOpening(async () => {
  // A formula in it is open in its own editor: the block is that editor's until it closes, and a paragraph opened
  // around its live field would take a copy of the field as its own (Escape then put back a field no editor ran).
  if (el.querySelector(LIVE_EDITOR) !== null) return false;
  // Its last commit not yet sent: edit on in that session, so both commits go as one write.
  const resumed = session === null ? resume(el) : null;
  const opening = resumed === null ? await open(el) : { ok: true, session: resumed } as const;
  // Replaced while opening (a swap that was already fetching), another session began, or a formula in it opened
  // in its own editor meanwhile: nothing to edit.
  if (!el.isConnected || session !== null || el.querySelector(LIVE_EDITOR) !== null) return false;
  if (!opening.ok) {
    if (!quiet) fail(el, `Cannot edit here: ${opening.reason}.`);
    return false;
  }
  session = opening.session;
  // Atoms are locked; scopes (an \em's text) stay editable, inheriting it from the element.
  for (const atom of session.locked) atom.contentEditable = "false";
  // Not "plaintext-only": Chromium then forces the source's whitespace to show
  // (white-space: pre-wrap) over any author style. Formatting a browser adds
  // (Ctrl+B, a paste) comes back as elements, which are read as their text.
  el.contentEditable = "true";
  el.classList.add("dev-text-editing");
  el.focus();
  return true;
});

/** The blocks among them: an inline one inside one of these opens it instead. */
const BLOCK_ELEMENTS = "p[data-src], li[data-src], td[data-src], th[data-src]";

/** The elements of those kinds, on the page. */
const EDITABLE_ELEMENTS = "p[data-src], li[data-src], td[data-src], th[data-src], em[data-src], strong[data-src], :not(pre) > code[data-src]";

/** The editable block at or above `target`, unless the double-click landed on an atom (formulas have their own editor). */
const editableAt = (target: EventTarget | null): HTMLElement | null => {
  const el = target instanceof Element ? target : null;
  // Inside another editor (the rule editor, a formula field), a double-click is that editor's: word, then cell. So
  // is one on a formula: its first click already opened the formula's editor, which a paragraph opened around it
  // would only wait on, holding the keys meant for the formula.
  if (el?.closest(".dev-rules, math-field, span.tex-src") != null) return null;
  const block = el?.closest<HTMLElement>(EDITABLE_ELEMENTS) ?? null;
  if (block === null || (el !== block && el?.closest("[data-src]") !== block)) return null;
  return block;
};

export const initTextEditor = (): void => {
  addStyles(String.raw`
/* Editable elements get white-space: pre-wrap from the browser, which would show
   the source's line breaks; the paragraph keeps its reading layout instead. */
.dev-text-editing { white-space: normal; outline: 2px solid var(--edit-outline, var(--control-border)); outline-offset: 3px; border-radius: 2px; cursor: text; }
.dev-text-editing:focus { outline-style: solid; }
/* A paragraph whose formula is open in its editor keeps its outline: it opens again when the formula closes. */
.dev-text-held { outline: 2px solid var(--edit-outline, var(--control-border)); outline-offset: 3px; border-radius: 2px; }
/* An empty element being edited (one just inserted) keeps a line's height, or Firefox draws it, and its caret, at none. */
.dev-text-editing:empty { min-block-size: 1lh; }
/* An empty inline one (a new \em{}) would have no width to click or type into. */
em.dev-text-editing:empty, strong.dev-text-editing:empty, code.dev-text-editing:empty { display: inline-block; min-inline-size: 1ch; }
/* The scopes of the open paragraph (TASK-1.42): an \em, \strong or \code edited in place. A flat tint of the
   text's own colour shows where each begins and ends, in either theme, stronger on the one the caret is in; no
   padding, border or box, so no text moves. */
.dev-text-editing :is(em, strong, code)[data-src]:not([contenteditable="false"]) {
  background-color: color-mix(in srgb, currentColor 8%, transparent);
  border-radius: 2px;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}
.dev-text-editing :is(em, strong, code)[data-caret-scope] {
  background-color: color-mix(in srgb, currentColor 16%, transparent);
}
`);
  document.addEventListener("dblclick", (event) => {
    // A double tap is taps.ts's; the dblclick some browsers send after it is not a second opening.
    if (session !== null || lastPointerWasTouch()) return;
    const el = editableAt(event.target);
    if (el === null) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    dropPendingReopen();
    void startHolding(el, { x: event.clientX, y: event.clientY });
  });
  onDoubleTap((target, point) => {
    const el = session === null ? editableAt(target) : null;
    if (el === null) return false;
    window.getSelection()?.removeAllRanges();
    dropPendingReopen();
    void startHolding(el, point);
    return true;
  });
  menu = createPrefixMenu((key) => { void chooseKey(key); });
  document.addEventListener("input", (event) => {
    if (session !== null && event.target === session.el) void updateMenu();
  });
  document.addEventListener("selectionchange", () => {
    if (session === null) return;
    markCaretScope(session);
    if (menu?.isOpen() === true) void updateMenu();
  });
  // While a rewrite is on its way, keys are kept for the block it reopens (see replay), not typed into the editor that is going.
  document.addEventListener("keydown", (event) => {
    if (typeahead() === null || event.isComposing) return;
    const name = keyName(event);
    // Modifier keys alone (the Shift of Shift+Tab) pass; everything else is held back from the page meanwhile.
    if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (name !== null) holdKey(name);
  }, true);
  document.addEventListener("keydown", (event) => {
    if (session === null) return;
    if (!session.el.contains(event.target as Node)) { escapeFromOutside(event); return; }
    if (menu?.key(event) === true) { event.preventDefault(); event.stopPropagation(); return; }
    if (enterOnTyped(session, event)) { event.preventDefault(); return; }
    const current = bindings();
    if (pressed(event, "insert-link", current)) { event.preventDefault(); startLink(session); return; }
    const wrap = WRAP_KEYS.find(([action]) => pressed(event, action, current))?.[1];
    if (wrap !== undefined) { event.preventDefault(); void insertInline(session, wrap); return; }
    if (swallowed(event, session.el)) { event.preventDefault(); return; }
    if (arrowAtEdge(session, event)) { event.preventDefault(); return; }
    if (event.key === "Escape") { event.preventDefault(); finish(true); return; }
    if (pressed(event, "save-text", current)) { event.preventDefault(); commit(); return; }
    const typing = session.el.matches(TYPING_BLOCKS);
    if (pressed(event, "split-block", current)) { event.preventDefault(); enter(session); return; }
    if (typing && mergesHere(event, session)) {
      event.preventDefault();
      void mergeBackward(session);
      return;
    }
    if (session.el.matches("li") && event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      void rewriteBlock(session, event.shiftKey ? "outdent" : "indent", charsBeforeCaret(session.el) ?? 0);
    }
  }, true);
  // A loose run (render/loose.ts) takes text only inside its \strong, \em or \code: forester refuses text written
  // straight at a tree's top level, so text typed between them would leave a tree that no longer builds.
  document.addEventListener("beforeinput", (event) => {
    if (session === null || !session.el.matches(LOOSE_PARAGRAPH) || !event.inputType.startsWith("insert")) return;
    const scope = scopeAt(session, window.getSelection()?.anchorNode ?? null);
    if (scope !== null && scope !== session.el) return;
    event.preventDefault();
    fail(session.el, String.raw`Not typed: text outside a \strong, \em or \code here would sit straight in the tree, which forester does not parse. Type inside one, or put the run in a \p.`);
  }, true);
  document.addEventListener("focusout", (event) => {
    if (session !== null && event.target === session.el) commit();
  });
  // Clicks inside an edited paragraph are caret moves, not openings of the formula editor.
  document.addEventListener("click", (event) => {
    if (session?.el.contains(event.target as Node) === true) event.stopPropagation();
  }, true);
  // A click or tap on a formula of the open paragraph edits it, the paragraph held open around it. On
  // window, so it comes before the formula editor's own click handler on the document.
  window.addEventListener("click", (event) => {
    const host = (event.target instanceof Element ? event.target.closest<HTMLElement>("span.tex-src[data-src]") : null) ?? formulaAt(event.clientX, event.clientY);
    if (host === null || host.hidden || event.button !== 0) return;
    // Another formula of a held paragraph: the formula editor moves to it, and the paragraph waits for that one.
    if (session === null && held?.el.contains(host) === true) { held.host = host; return; }
    if (session === null || !session.locked.includes(host)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void editFormulaIn(session, host);
  }, true);
  document.addEventListener("pointerdown", (event) => {
    if (held === null || !(event.target instanceof Element) || event.target.closest("math-field, textarea.dev-source-text, .dev-view-bar") !== null) return;
    held.pointer = held.el.contains(event.target) ? { x: event.clientX, y: event.clientY } : null;
  }, true);
  document.addEventListener(FORMULA_CLOSED, (event) => {
    if (event.target instanceof HTMLElement) void reopenHeld(event.target, (event as CustomEvent<FormulaClosed>).detail.by);
  });
  registerBusy(() => session !== null || writing);
  registerOpener((el) => {
    if (session !== null || !el.matches(EDITABLE_ELEMENTS)) return false;
    void openWithCaretIn(el);
    return true;
  }, (el) => session === null && el.matches(EDITABLE_ELEMENTS));
  void openPending();
  void openInlinePending();
  // An element inserted before the rebuild opens on the new page, as after a reload.
  onContentSwapped(() => { void openPending(); void openInlinePending(); });
};
