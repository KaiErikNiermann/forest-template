/*
 * Where the page's editors wrote, waiting to be judged for emptiness
 * (empty.ts, TASK-1.34): an element emptied out by an edit is removed once its
 * editor has closed, so each write's range is kept until then.
 *
 * The ranges follow every later edit of the file the way the page's spans do
 * (core.ts shiftPageSpans calls shiftEdited); one that a later edit cut into
 * is dropped, since that edit's own range covers it. They are kept in session
 * storage, across a reload landing between the write and the judging.
 */

import { shiftSpan, type SourceSpan, type SpanEdit } from "../../build/source-span";

const KEY = "dev-empty-edited";
/** Plenty for the writes of one editing session; the oldest go first. */
const LIMIT = 64;

export interface Edited extends SourceSpan {
  /** When it was written: a range whose element never shows on the page is given up after a while. */
  readonly at: number;
}

const isEdited = (value: unknown): value is Edited => {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r["file"] === "string" && Number.isSafeInteger(r["start"]) && Number.isSafeInteger(r["end"]) && typeof r["at"] === "number";
};

export const loadEdited = (): Edited[] => {
  const raw = sessionStorage.getItem(KEY);
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed.filter(isEdited) : [];
};

export const saveEdited = (all: readonly Edited[]): void => {
  if (all.length === 0) sessionStorage.removeItem(KEY);
  else sessionStorage.setItem(KEY, JSON.stringify(all.slice(-LIMIT)));
};

/** Move each range past `edit`, dropping one it cut into. */
export const shiftEdited = (edit: SpanEdit): void => {
  const all = loadEdited();
  if (all.length === 0) return;
  saveEdited(all.flatMap((e) => {
    const moved = shiftSpan(e, edit);
    return moved === null ? [] : [{ ...moved, at: e.at }];
  }));
};

/** Listeners told when a range is noted: empty.ts starts looking. */
const noticed: (() => void)[] = [];
export const onEdited = (listener: () => void): void => { noticed.push(listener); };

/** Note what an editor's write `edit` left, after the page's spans have been shifted past it. */
export const noteEdited = (edit: SpanEdit): void => {
  const range = { file: edit.file, start: edit.start, end: edit.newEnd };
  const kept = loadEdited().filter((e) => e.file !== range.file || e.start < range.start || e.end > range.end);
  saveEdited([...kept, { ...range, at: Date.now() }]);
  for (const listener of noticed) listener();
};
