/*
 * Editing a paragraph's text in place (TASK-1.3): double-click (or, on a
 * touch screen, double-tap: taps.ts) a paragraph, list item or table cell, type, then Enter or click away to write it back;
 * Escape puts it back as it was.
 *
 * Inline elements (formulas, emphasis, citations, links) stay as they are:
 * they are atoms the caret moves around but not into, and their source is
 * kept byte for byte. The text between them maps to the source between them
 * (scripts/build/prose/text-edit.ts says why this needs no spans on text), and
 * a paragraph opens only when that mapping is exact. The write is the
 * smallest splice of the body, through /__dev/source-edit.
 *
 * Typing a backslash and a name (\ul, \li, …) opens a menu of the elements
 * that may be inserted from here (TASK-1.4, prefix.ts): choosing one saves
 * the text without the prefix, inserts the element through the AST editor
 * (/__dev/ast-insert), and once the page has rebuilt opens the new element
 * for typing.
 */

import { formatSourceSpan, type SourceSpan } from "../../build/source-span";
import { bodyOf, editedBody, gapsAgree, segment, smallestSplice, type ByteRange, type Segments } from "../../build/prose/text-edit";
import type { Insertion } from "../../build/prose/insertions";
import type { ViewNode } from "../../build/prose/view";
import { addStyles, confirmWrite, errorBox, onContentSwapped, readSource, registerBusy, registerOpener, spanOf, whileOpening, writeSource } from "./core";
import { createPrefixMenu, type PrefixMenu } from "./prefix";
import { lastPointerWasTouch, onDoubleTap } from "./taps";
import { enqueueWrite, notice, settled } from "./pending";
import { headers, nodeAt, rememberAcrossReload, takeRemembered, viewOf } from "./views";

/** The kinds whose text can be edited here, when all their content is inline. */
const EDITABLE = new Set(["p", "li", "td", "th"]);

interface Session {
  readonly el: HTMLElement;
  readonly span: SourceSpan;
  readonly bytes: Uint8Array;
  readonly body: ByteRange;
  readonly segments: Segments;
  readonly atoms: readonly HTMLElement[];
  /** The gap texts as the page showed them when editing began. */
  readonly shown: readonly string[];
  /** The children as they were, to put back on Escape or a failed write. */
  readonly snapshot: readonly Node[];
  /** The view node edited, for inserting after it. */
  readonly id: string;
  /** What may be inserted from here, or why nothing can; fetched when the menu first opens. */
  insertions: Promise<readonly Insertion[] | string> | null;
}

let session: Session | null = null;
let writing = false;

const decoder = new TextDecoder();
const isAtom = (node: Node): node is HTMLElement => node.nodeType === Node.ELEMENT_NODE && !(node as HTMLElement).classList.contains("dev-source-error");

/** The page's gap texts around `atoms` among `el`'s children, and whether each atom is still there. */
const readGaps = (el: HTMLElement, atoms: readonly HTMLElement[]): { gaps: string[]; kept: boolean[] } => {
  const kept = atoms.map((a) => a.parentNode === el);
  const gaps = [""];
  for (const child of el.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) gaps[gaps.length - 1] += child.textContent ?? "";
    else if (atoms.includes(child as HTMLElement)) gaps.push("");
    // Anything else typed into the paragraph (a <br>, a stray wrapper) counts as its text.
    else if (isAtom(child)) gaps[gaps.length - 1] += child.textContent ?? "";
  }
  return { gaps, kept };
};

type Opening = { readonly ok: true; readonly session: Session } | { readonly ok: false; readonly reason: string };

const isEditableNode = (node: ViewNode | undefined): boolean =>
  node !== undefined && EDITABLE.has(node.kind) && node.children.every((c) => c.role === "inline");

/** Map `el`'s children onto its source, or say why they do not map. */
const open = async (el: HTMLElement): Promise<Opening> => {
  const first = spanOf(el);
  if (first === null) return { ok: false, reason: "this element names no source" };
  // Earlier edits to this file are written first: the source read below is then current, and so is the span.
  await settled(first.file);
  const span = spanOf(el);
  if (span === null) return { ok: false, reason: "this element names no source" };
  const view = await viewOf(span.file);
  // Said as such: "not editable here" would send one looking at the markup.
  if (view === null) return { ok: false, reason: "this file's tree could not be loaded from the dev server" };
  const node = nodeAt(view, span.start, span.end);
  if (!isEditableNode(node)) return { ok: false, reason: "only paragraphs, list items and cells holding text can be edited here" };
  const text = await readSource(span);
  if (text === null) return { ok: false, reason: "the source could not be read" };
  const bytes = new TextEncoder().encode(text);
  const body = bodyOf(bytes);
  if (body === null) return { ok: false, reason: "no braced body to edit" };
  const atoms = [...el.childNodes].filter(isAtom);
  const ranges: ByteRange[] = [];
  for (const atom of atoms) {
    const s = spanOf(atom);
    if (s?.file !== span.file) return { ok: false, reason: `a ${atom.tagName.toLowerCase()} here names no source of its own` };
    ranges.push({ start: s.start - span.start, end: s.end - span.start });
  }
  const segments = segment(bytes, body, ranges);
  const { gaps } = readGaps(el, atoms);
  if (segments === null || !gapsAgree(segments.gaps, gaps)) return { ok: false, reason: "the text on the page does not map back to its source exactly" };
  const snapshot = [...el.childNodes].map((n) => n.cloneNode(true));
  return { ok: true, session: { el, span, bytes, body, segments, atoms, shown: gaps, snapshot, id: node!.id, insertions: null } };
};

const finish = (restore: boolean): void => {
  const current = session;
  if (current === null) return;
  session = null;
  menu?.hide();
  if (restore) current.el.replaceChildren(...current.snapshot);
  current.el.removeAttribute("contenteditable");
  // An error from this session no longer applies once it ends.
  if (current.el.nextElementSibling?.classList.contains("dev-source-error") === true) current.el.nextElementSibling.remove();
  current.el.classList.remove("dev-text-editing");
  for (const atom of current.atoms) atom.removeAttribute("contenteditable");
};

const fail = (el: HTMLElement, message: string, detail?: string): void => {
  if (el.nextElementSibling?.classList.contains("dev-source-error") === true) el.nextElementSibling.remove();
  const box = errorBox(message, detail);
  box.addEventListener("click", () => box.remove());
  el.after(box);
};

/** What the session's element now holds, as the new body of its source, or why it cannot be written. */
const bodyNow = (current: Session): { readonly ok: true; readonly body: string } | { readonly ok: false; readonly reason: string } => {
  const { gaps, kept } = readGaps(current.el, current.atoms);
  return editedBody(current.segments, current.shown, gaps, kept);
};

/**
 * Write `body` as the session's new source body, if it changed. The session's
 * bytes are its element's source when it opened; the element's span may have
 * moved since (earlier writes landing), so the place is read from it now.
 */
const writeBody = async (current: Session, body: string): Promise<{ readonly ok: true; readonly changed: boolean } | { readonly ok: false; readonly message: string; readonly detail?: string }> => {
  const oldBody = decoder.decode(current.bytes.subarray(current.body.start, current.body.end));
  const splice = smallestSplice(oldBody, body);
  if (splice === null) return { ok: true, changed: false };
  const live = spanOf(current.el) ?? current.span;
  const at = live.start + current.body.start;
  const target = { file: live.file, start: at + splice.start, end: at + splice.end };
  const expected = decoder.decode(current.bytes.subarray(current.body.start + splice.start, current.body.start + splice.end));
  // A stand-in host: writeSource gives its host the edited span, but the
  // paragraph keeps its own (shifted with the rest of the page).
  const host = document.createElement("span");
  host.dataset["src"] = formatSourceSpan(target);
  const written = await writeSource(host, target, expected, splice.text);
  if (!written.ok) return written;
  confirmWrite(current.el);
  return { ok: true, changed: true };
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
 * already shows the text. A text that cannot be written keeps the session
 * open; a write that fails keeps the text shown, with Retry and Revert.
 */
const commit = async (): Promise<void> => {
  const current = session;
  if (current === null || writing) return;
  const now = bodyNow(current);
  if (!now.ok) { fail(current.el, `Not saved: ${now.reason}.`); return; }
  finish(false);
  await writeInBackground(current, now.body);
};

const writeInBackground = async (current: Session, body: string): Promise<void> => {
  const written = await enqueueWrite(current.span.file, () => writeBody(current, body), (r) => r.ok && r.changed);
  if (written.ok) return;
  const box = notice(`Not saved: ${written.message}`, [
    ["Retry", () => { box.remove(); void writeInBackground(current, body); }],
    ["Revert", () => { box.remove(); current.el.replaceChildren(...current.snapshot.map((n) => n.cloneNode(true))); }],
  ]);
  current.el.after(box);
};

// ---- insertion by prefix ------------------------------------------------------

/** Where the page opens the element an insertion made, across the reload that follows it. */
const PENDING_KEY = "dev-prose-insert-focus";

/** Open node `id` of `file` for typing on the page the coming rebuild brings (an element another module inserted). */
export const openAfterRebuild = (file: string, id: string): void => { rememberAcrossReload(PENDING_KEY, file, id); };

let menu: PrefixMenu | null = null;

/** The backslash prefix just before the caret in the session's own text, with its range; null when there is none. */
const prefixAtCaret = (current: Session): { readonly typed: string; readonly range: Range } | null => {
  const selection = window.getSelection();
  if (selection === null || !selection.isCollapsed || selection.anchorNode?.nodeType !== Node.TEXT_NODE) return null;
  const text = selection.anchorNode as Text;
  // Only the element's own text: not inside an atom or a stray wrapper.
  if (text.parentNode !== current.el) return null;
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

const updateMenu = async (): Promise<void> => {
  const current = session;
  if (current === null || menu === null) return;
  const prefix = prefixAtCaret(current);
  if (prefix === null) { menu.hide(); return; }
  current.insertions ??= fetchInsertions(current);
  const insertions = await current.insertions;
  // The text may have moved on while the list was fetched: read the caret again.
  const now = session === current ? prefixAtCaret(current) : null;
  if (now === null) { menu.hide(); return; }
  menu.show(insertions, now.typed, caretRect(now.range, current.el));
};

const insertChosen = async (insertion: Insertion): Promise<void> => {
  const current = session;
  if (current === null || writing) return;
  menu?.hide();
  prefixAtCaret(current)?.range.deleteContents();
  writing = true;
  try {
    if (!(await saveText(current))) return;
    // The text write changed the file: the insertion names its new digest.
    const view = await viewOf(current.span.file);
    if (view === null) { fail(current.el, "Not inserted: this file's tree could not be loaded."); return; }
    const response = await fetch(`/__dev/ast-insert?file=${encodeURIComponent(current.span.file)}`, {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify({ digest: view.digest, id: current.id, name: insertion.name }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    const body = (response.ok ? JSON.parse(text) : { reason: (JSON.parse(text) as { reason?: string }).reason ?? text }) as { focus?: string | null; reason?: string };
    if (!response.ok) { fail(current.el, `Not inserted: ${body.reason ?? response.status}.`); return; }
    if (typeof body.focus === "string") rememberAcrossReload(PENDING_KEY, current.span.file, body.focus);
    finish(false);
    // The rebuild reloads the page with the new element; until then this page's spans are stale.
  } catch (error) {
    fail(current.el, "Not inserted: the request failed.", error instanceof Error ? error.message : String(error));
  } finally {
    writing = false;
  }
};

/**
 * Enter with a prefix before the caret: the prefix is never saved as text. It
 * waits for the list (Enter can come before it arrives), then inserts the
 * element named exactly, or the only one matching, or shows the menu when
 * several match. When none does, Enter commits as usual, and the commit says
 * why a backslash cannot be written.
 */
const enterOnPrefix = async (): Promise<void> => {
  const current = session;
  if (current === null) return;
  current.insertions ??= fetchInsertions(current);
  const insertions = await current.insertions;
  const prefix = session === current ? prefixAtCaret(current) : null;
  if (prefix === null) return;
  const typed = prefix.typed.toLowerCase();
  const matching = typeof insertions === "string" ? [] : insertions.filter((i) => i.name.startsWith(typed));
  const chosen = matching.find((i) => i.name === typed) ?? (matching.length === 1 ? matching[0] : undefined);
  if (chosen !== undefined) await insertChosen(chosen);
  else if (matching.length > 1) await updateMenu();
  else await commit();
};

/** After the reload an insertion caused: open the element it made for typing. */
const openPending = async (): Promise<void> => {
  const kept = await takeRemembered(PENDING_KEY);
  if (kept === null || session !== null) return;
  kept.el.scrollIntoView({ block: "nearest" });
  await start(kept.el);
};

const start = (el: HTMLElement): Promise<void> => whileOpening(async () => {
  const opening = await open(el);
  // Replaced while opening (a swap that was already fetching), or another session began: nothing to edit.
  if (!el.isConnected || session !== null) return;
  if (!opening.ok) { fail(el, `Cannot edit here: ${opening.reason}.`); return; }
  session = opening.session;
  for (const atom of session.atoms) atom.contentEditable = "false";
  // Not "plaintext-only": Chromium then forces the source's whitespace to show
  // (white-space: pre-wrap) over any author style. Formatting a browser adds
  // (Ctrl+B, a paste) comes back as elements, which are read as their text.
  el.contentEditable = "true";
  el.classList.add("dev-text-editing");
  el.focus();
});

/** The elements of those kinds, on the page. */
const EDITABLE_ELEMENTS = "p[data-src], li[data-src], td[data-src], th[data-src]";

/** The editable block at or above `target`, unless the double-click landed on an atom (formulas have their own editor). */
const editableAt = (target: EventTarget | null): HTMLElement | null => {
  const el = target instanceof Element ? target : null;
  // Inside another editor (the rule editor, a formula field), a double-click is that editor's: word, then cell.
  if (el?.closest(".dev-rules, math-field") != null) return null;
  const block = el?.closest<HTMLElement>(EDITABLE_ELEMENTS) ?? null;
  if (block === null || (el !== block && el?.closest("[data-src]") !== block)) return null;
  return block;
};

export const initTextEditor = (): void => {
  addStyles(`
/* Editable elements get white-space: pre-wrap from the browser, which would show
   the source's line breaks; the paragraph keeps its reading layout instead. */
.dev-text-editing { white-space: normal; outline: 2px solid var(--link-color, #174d8b); outline-offset: 3px; border-radius: 2px; cursor: text; }
.dev-text-editing:focus { outline-style: solid; }
/* An empty element being edited (one just inserted) keeps a line's height, or Firefox draws it, and its caret, at none. */
.dev-text-editing:empty { min-block-size: 1lh; }
`);
  document.addEventListener("dblclick", (event) => {
    // A double tap is taps.ts's; the dblclick some browsers send after it is not a second opening.
    if (session !== null || lastPointerWasTouch()) return;
    const el = editableAt(event.target);
    if (el === null) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    void start(el);
  });
  onDoubleTap((target) => {
    const el = session === null ? editableAt(target) : null;
    if (el === null) return false;
    window.getSelection()?.removeAllRanges();
    void start(el);
    return true;
  });
  menu = createPrefixMenu((insertion) => { void insertChosen(insertion); });
  document.addEventListener("input", (event) => {
    if (session !== null && event.target === session.el) void updateMenu();
  });
  document.addEventListener("selectionchange", () => {
    if (session !== null && menu?.isOpen() === true) void updateMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (session === null || !session.el.contains(event.target as Node)) return;
    if (menu?.key(event) === true) { event.preventDefault(); event.stopPropagation(); return; }
    if (event.key === "Enter" && !event.shiftKey && prefixAtCaret(session) !== null) { event.preventDefault(); void enterOnPrefix(); return; }
    if (event.key === "Escape") { event.preventDefault(); finish(true); }
    else if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void commit(); }
  }, true);
  document.addEventListener("focusout", (event) => {
    if (session !== null && event.target === session.el) void commit();
  });
  // Clicks inside an edited paragraph are caret moves, not openings of the formula editor.
  document.addEventListener("click", (event) => {
    if (session?.el.contains(event.target as Node) === true) event.stopPropagation();
  }, true);
  registerBusy(() => session !== null || writing);
  registerOpener((el) => {
    if (session !== null || !el.matches(EDITABLE_ELEMENTS)) return false;
    void start(el);
    return true;
  });
  void openPending();
  // An element inserted before the rebuild opens on the new page, as after a reload.
  onContentSwapped(() => { void openPending(); });
};
