/*
 * In-page editing of a code block (TASK-1.23).
 *
 * Double-click (or, on a touch screen, double-tap) a `\codeblock{lang}{…}`: the
 * block is replaced by a monospace text area holding the body exactly as
 * written, a list of the languages the page highlights for the first argument,
 * and a Twoslash switch that makes the call a `\twoslash{lang}{…}` (the build
 * then type-checks the code, so its names show their types on hover) or back.
 * Only the macro's name changes with it: language and body stay as written. Shift+Enter (the "save text" key, hotkeys.ts) or clicking away
 * writes it back; Escape puts the block back as it was. A plain text area, not
 * a code editor: the body is verbatim source, and nothing may reflow, escape
 * or indent it behind the author's back.
 *
 * The write is the smallest splice of the call (src/build/prose/
 * text-edit.ts), so only the bytes that differ are replaced, and it runs in
 * the background like a paragraph's text (pending.ts enqueueWrite): the page
 * shows the new code at once, and a write that fails keeps it with Retry and
 * Revert.
 */

import { codeBlockProblem, formatCodeBlock, parseCodeBlock, placeBody, shownBody, type CodeBlockSource } from "../../build/prose/codeblock-source";
import { CODE_LANGUAGES } from "../../../theme/dev/javascript-source/code-languages";
import { bindings, pressed } from "../hotkeys";
import { pageBehindFile } from "./blocks";
import { addStyles, errorBox, readSource, registerBusy, registerOpener, spanOf, whileOpening, writeEdit } from "./core";
import { enqueueWrite, notice, settled } from "./pending";
import { lastPointerWasTouch, onDoubleTap } from "./taps";

const HOST = "pre.code-block[data-src]";
const INDENT = "  ";

const CSS = String.raw`
.dev-code-editor {
  display: flex; flex-direction: column; gap: 4px; margin-block: 1.6em;
  padding: 6px; box-sizing: border-box;
  border: 1px solid var(--link-color, #174d8b); border-radius: var(--radius-lg, 6px);
  background: var(--surface-color, #f4f4f6);
}
.dev-code-editor[aria-busy="true"] { opacity: 0.6; }
.dev-code-bar { display: flex; align-items: center; gap: 8px; font: 0.8125rem/1.45 var(--font-ui, system-ui, sans-serif); color: var(--text-color, #1b1b21); }
.dev-code-lang {
  font: inherit; color: inherit; padding: 2px 4px; min-inline-size: 8ch;
  border: var(--border-hairline, 1px solid #c8c8d0); border-radius: var(--radius-md, 4px); background: var(--bg-color, #fff);
}
.dev-code-twoslash { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; cursor: pointer; }
.dev-code-hint { margin-inline-start: auto; opacity: 0.75; }
.dev-code-text {
  display: block; inline-size: 100%; box-sizing: border-box; block-size: var(--dev-code-height, auto); min-block-size: 3lh; max-block-size: 70vh;
  margin: 0; padding: 0.6em 0.8em; resize: none; overflow: auto; tab-size: 2; white-space: pre-wrap;
  font-family: var(--code-font-stack, ui-monospace, monospace); font-size: 0.9rem; line-height: 1.55;
  font-variant-ligatures: none; /* typed text shows its characters, as an input does */
  border: var(--border-hairline, 1px solid #c8c8d0); border-radius: var(--radius-md, 4px);
  background: var(--bg-color, #fff); color: var(--text-color, #1b1b21);
}
`;

interface Session {
  readonly pre: HTMLElement;
  readonly code: HTMLElement | null;
  readonly box: HTMLElement;
  readonly field: HTMLTextAreaElement;
  readonly select: HTMLSelectElement;
  readonly twoslash: HTMLInputElement;
  /** The call as read when the editor opened: what a write expects. */
  readonly original: string;
  readonly source: CodeBlockSource;
  /** The file the block is in. */
  readonly file: string;
  saving: boolean;
  error: HTMLElement | null;
}

let session: Session | null = null;
let writing = 0;

let extraNames: Promise<readonly string[]> | null = null;
/** The languages a forest adds in highlight/extra-languages.ts (src/build/stages/extra-languages.ts), as the page registers them. */
const extraLanguages = (): Promise<readonly string[]> => {
  extraNames ??= (async () => {
    try {
      const base = document.documentElement.dataset["baseUrl"] ?? "/";
      const url = `${base.endsWith("/") ? base : `${base}/`}extra-languages.js`;
      const module = (await import(/* @vite-ignore */ url)) as { default: readonly (readonly [string, unknown])[] };
      return module.default.map(([name]) => name);
    } catch {
      // Not served (or none, or a passing failure): the built-in languages are the list this time; the next picker asks again.
      extraNames = null;
      return [];
    }
  })();
  return extraNames;
};

/** The picker's languages: what the page highlights, the forest's own, and the block's current one when it is neither. */
const languageChoices = async (current: string): Promise<readonly string[]> => {
  const names = new Set([...CODE_LANGUAGES, ...await extraLanguages()]);
  return [...names, ...(names.has(current) ? [] : [current])];
};

const fitHeight = (field: HTMLTextAreaElement): void => {
  field.style.removeProperty("--dev-code-height");
  // scrollHeight leaves out the borders a border-box height includes.
  const borders = field.offsetHeight - field.clientHeight;
  field.style.setProperty("--dev-code-height", `${field.scrollHeight + borders}px`);
};

const showError = (s: Session, message: string, detail?: string): void => {
  s.error?.remove();
  s.error = errorBox(message, detail);
  s.box.append(s.error);
};

const close = (s: Session): void => {
  // Leave the session first: removing a focused field fires focusout, which would commit this same session again.
  if (session === s) session = null;
  s.box.remove();
  s.pre.hidden = false;
};

/** The page's own highlighter (theme/dev/javascript-source/forester.ts), installed on load. */
interface CodeHost {
  readonly rehighlightCodeBlock?: (pre: HTMLElement) => void;
}

const LANGUAGE_CLASS = /(^|\s)language-\S+/g;

/**
 * Show the saved call in the block until the rebuild brings the real page: its language classes
 * and body, drawn by the highlighter the page draws every block with, so the rebuild changes
 * nothing. A Twoslash block stays plain text, since its drawing comes from the build.
 */
const showBlock = (s: Session, next: CodeBlockSource): void => {
  const lang = next.lang.trim();
  for (const el of [s.pre, s.code]) {
    if (el !== null) el.className = `${el.className.replace(LANGUAGE_CLASS, "")} language-${lang}`.trim();
  }
  if (s.code === null) return;
  s.code.textContent = shownBody(next.body);
  (window as Window & { __foresterContent?: CodeHost }).__foresterContent?.rehighlightCodeBlock?.(s.pre);
};

const writeInBackground = async (s: Session, call: string, previous: readonly Node[]): Promise<void> => {
  writing += 1;
  try {
    const result = await enqueueWrite(s.file, () => writeEdit(s.pre, s.original, call), (r) => r.ok && r.changed);
    if (result.ok) return;
    const box = notice(`Not saved: ${result.message}`, [
      ["Retry", () => { box.remove(); void writeInBackground(s, call, previous); }],
      ["Revert", () => { box.remove(); s.code?.replaceChildren(...previous.map((n) => n.cloneNode(true))); }],
    ]);
    s.pre.after(box);
  } finally {
    writing -= 1;
  }
};

const nextSource = (s: Session): CodeBlockSource => {
  const picked = s.select.value;
  // A language left as it was keeps its own spelling (spaces inside the braces included).
  return { ...s.source, macro: s.twoslash.checked ? "twoslash" : "codeblock", lang: picked === s.source.lang.trim() ? s.source.lang : picked, body: placeBody(s.source.body, s.field.value) };
};

const commit = async (s: Session): Promise<void> => {
  if (s.saving) return;
  const next = nextSource(s);
  const call = formatCodeBlock(next);
  if (call === s.original) { close(s); return; }
  const problem = codeBlockProblem(s.source, next);
  if (problem !== null) { showError(s, `Not saved: ${problem}.`); return; }
  const previous = s.code === null ? [] : [...s.code.childNodes].map((n) => n.cloneNode(true));
  s.saving = true;
  close(s);
  showBlock(s, next);
  await writeInBackground(s, call, previous);
};

/** Tab indents (the selected lines, or the caret to the next stop) and Shift+Tab outdents; Escape then Tab leaves the field. */
const indent = (field: HTMLTextAreaElement, outdent: boolean): void => {
  const { value, selectionStart: from, selectionEnd: to } = field;
  const lineStart = value.lastIndexOf("\n", from - 1) + 1;
  const multiline = value.slice(from, to).includes("\n");
  if (!multiline && !outdent) {
    insert(field, " ".repeat(INDENT.length - ((from - lineStart) % INDENT.length)), from, to);
    return;
  }
  const lines = value.slice(lineStart, to).split("\n");
  const next = lines.map((line) => outdent ? line.replace(/^(?: {1,2}|\t)/, "") : (line === "" ? line : INDENT + line));
  const text = next.join("\n");
  if (text === value.slice(lineStart, to)) return;
  insert(field, text, lineStart, to);
  if (multiline) { field.setSelectionRange(lineStart, lineStart + text.length); return; }
  const caret = Math.max(lineStart, from - ((lines[0] ?? "").length - (next[0] ?? "").length));
  field.setSelectionRange(caret, caret);
};

/** Replace `[from, to)` through the browser's own edit command, so undo keeps working; falls back to setRangeText. */
const insert = (field: HTMLTextAreaElement, text: string, from: number, to: number): void => {
  field.setSelectionRange(from, to);
  // eslint-disable-next-line sonarjs/deprecation -- the only way to type into a text area with undo; setRangeText covers its absence
  if (!document.execCommand("insertText", false, text)) field.setRangeText(text, from, to, "end");
  fitHeight(field);
};

const wireKeys = (s: Session): void => {
  s.box.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(s); return; }
    if (pressed(e, "save-text", bindings()) || ((e.ctrlKey || e.metaKey) && e.key === "Enter")) {
      e.preventDefault();
      e.stopPropagation();
      void commit(s);
      return;
    }
    if (e.key === "Tab" && e.target === s.field && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); indent(s.field, e.shiftKey); }
  }, { capture: true });
  s.box.addEventListener("focusout", (e) => {
    const to = e.relatedTarget;
    if (to instanceof Node && s.box.contains(to)) return;
    if (session === s) void commit(s);
  });
  // A double-click here picks a word; it is not the page's (a list item around the block would open for text).
  s.box.addEventListener("dblclick", (e) => { e.stopPropagation(); });
  s.field.addEventListener("input", () => { fitHeight(s.field); });
};

const languagePicker = async (current: string): Promise<HTMLSelectElement> => {
  const select = document.createElement("select");
  select.className = "dev-code-lang";
  select.setAttribute("aria-label", "Language");
  for (const name of await languageChoices(current)) select.append(new Option(name, name));
  select.value = current;
  return select;
};

const twoslashSwitch = (on: boolean): { readonly label: HTMLLabelElement; readonly input: HTMLInputElement } => {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = on;
  const label = document.createElement("label");
  label.className = "dev-code-twoslash";
  label.title = "Type-check the code when the page builds, so names show their types on hover";
  label.append(input, "Twoslash");
  return { label, input };
};

const openEditor = (pre: HTMLElement): Promise<void> => whileOpening(async () => {
  if (pageBehindFile()) { fail(pre, "the page is catching up with an edit: open it again once it has rebuilt"); return; }
  const first = spanOf(pre);
  if (first === null) return;
  // Earlier edits to this file are written first: the source read below is then current, and so is the span.
  await settled(first.file);
  const span = spanOf(pre);
  if (span === null) return;
  const text = await readSource(span);
  // Replaced while reading (a swap that was already fetching), or another editor opened meanwhile.
  if (text === null || !pre.isConnected || session !== null) return;
  const source = parseCodeBlock(text);
  if (source === null) { fail(pre, String.raw`only a \codeblock{language}{code} or \twoslash{language}{code} call can be edited here`); return; }

  const field = document.createElement("textarea");
  field.className = "dev-code-text";
  // As the page draws it, not as the tree indents it: placeBody puts it back in the tree's layout on save.
  field.value = shownBody(source.body);
  field.spellcheck = false;
  field.setAttribute("aria-label", "Code");
  field.setAttribute("autocapitalize", "off");
  field.setAttribute("autocomplete", "off");
  const select = await languagePicker(source.lang.trim());
  if (!pre.isConnected || session !== null) return;
  const hint = document.createElement("span");
  hint.className = "dev-code-hint";
  hint.textContent = `${bindings()["save-text"]} saves, Esc cancels`;
  const bar = document.createElement("div");
  bar.className = "dev-code-bar";
  const { label: twoslashLabel, input: twoslash } = twoslashSwitch(source.macro === "twoslash");
  bar.append(select, twoslashLabel, hint);
  const box = document.createElement("div");
  box.className = "dev-code-editor";
  box.append(bar, field);

  const s: Session = { pre, code: pre.querySelector<HTMLElement>(":scope > code"), box, field, select, twoslash, original: text, source, file: span.file, saving: false, error: null };
  session = s;
  window.getSelection()?.removeAllRanges();
  pre.hidden = true;
  pre.after(box);
  wireKeys(s);
  fitHeight(field);
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
});

const fail = (pre: HTMLElement, message: string): void => {
  if (pre.nextElementSibling?.matches(".dev-source-error") === true) pre.nextElementSibling.remove();
  const box = errorBox(`Cannot edit here: ${message}.`);
  box.addEventListener("click", () => { box.remove(); });
  pre.after(box);
};

const hostAt = (target: EventTarget | null): HTMLElement | null => {
  const el = target instanceof Element ? target : null;
  // Inside another editor, or on the block's own buttons, a double-click is not an opening.
  if (el === null || el.closest(".dev-code-editor, .dev-rules, math-field, .code-toolbar") !== null) return null;
  const host = el.closest<HTMLElement>(HOST);
  return host === null || host.hidden ? null : host;
};

const edit = (pre: HTMLElement): void => {
  const previous = session;
  void (async () => {
    if (previous !== null) await commit(previous);
    if (session === null) await openEditor(pre);
  })();
};

export const initCodeEditor = (): void => {
  addStyles(CSS);
  document.addEventListener("dblclick", (event) => {
    // A double tap is taps.ts's; the dblclick some browsers send after it is not a second opening.
    if (lastPointerWasTouch()) return;
    const pre = hostAt(event.target);
    if (pre === null) return;
    event.preventDefault();
    event.stopPropagation();
    edit(pre);
  }, { capture: true });
  onDoubleTap((target) => {
    // Inside the editor a double tap picks a word, and no other editor takes it.
    if (target.closest(".dev-code-editor") !== null) return true;
    const pre = hostAt(target);
    if (pre === null) return false;
    edit(pre);
    return true;
  });
  registerBusy(() => session !== null || writing > 0);
  registerOpener((el) => {
    if (!el.matches(HOST)) return false;
    edit(el);
    return true;
  }, (el) => el.matches(HOST));
};
