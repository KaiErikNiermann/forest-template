/*
 * Copy any LaTeX on the page (TASK-22, TASK-22.1). Pointing at a formula or a
 * LaTeX figure shows a small copy button at its top end; it opens a panel with
 * two copies and a list of macros:
 *
 *   - Source: the bytes of the formula's or figure's span, exactly as written.
 *   - Document: a standalone LaTeX document with the macros the source uses
 *     (the forest's `\def`s as `\providecommand`s) and its packages, or, for
 *     a figure, the document forester compiled for it; its opening comment
 *     names the TeX Live packages it needs.
 *   - Macros: each macro the source uses, drawn as the page draws it, with a
 *     button that opens its definition in the editor (/__dev/open).
 *
 * Dev only: the page carries a source span, not source (and not a figure's
 * LaTeX), so the text is read from the trees by /__dev/latex-copy
 * (src/build/latex-copy/routes.ts).
 */

import { CONTENT_SWAPPED } from "../events";
import { glyph } from "../icons";
import { addStyles, errorBox } from "./core";
import { headers } from "./views";

/** What a LaTeX block is on the page: display math, a figure, a block of its own. Inline math has no room for a button, so it has none. */
const TARGETS = 'article span.tex-src[data-src][data-display="block"], article figure.tex-figure[data-src], article span.tex-block[data-src]';
/** How long the pointer may be away from a target and its button before the button goes. */
const LEAVE_MS = 250;
/** How long a copy button shows its check. */
const CHECK_MS = 1500;
/** The button's size, the code blocks' copy button's (at least WCAG 2.2 SC 2.5.8's 24px target), in CSS px. */
const BUTTON = 28;
/** A block target's button sits this far inside its frame's top end, as a code block's does (0.55em of its 14px code). */
const INSET = 8;
/** The gap between a one-line block's drawing and the button beside it. */
const BESIDE = 8;

interface MacroInfo {
  readonly name: string;
  readonly args: number;
  readonly def: string;
  readonly file: string;
  readonly line: number;
  readonly direct: boolean;
  readonly preview: string | null;
}

interface CopyAnswer {
  readonly kind: "formula" | "figure";
  readonly direct: string;
  readonly templated: string;
  readonly packages: readonly string[];
  readonly macros: readonly MacroInfo[];
}

const isCopyAnswer = (value: unknown): value is CopyAnswer =>
  typeof value === "object" && value !== null
  && typeof (value as CopyAnswer).direct === "string"
  && typeof (value as CopyAnswer).templated === "string"
  && Array.isArray((value as CopyAnswer).macros);

type Tab = "copy" | "macros";

let trigger: HTMLButtonElement | null = null;
let panel: HTMLElement | null = null;
let anchor: HTMLElement | null = null;
let leaveTimer = 0;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** Write `text` to the clipboard: the async API where the page may use it, else a selected textarea (a LAN address is not a secure context). */
export const writeClipboard = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.insetBlockStart = "0";
    document.body.append(field);
    field.select();
    // eslint-disable-next-line sonarjs/deprecation -- the only copy a page on a plain-http LAN address has; the async API needs a secure context
    const copied = document.execCommand("copy");
    field.remove();
    return copied;
  }
};

const setGlyph = (button: HTMLElement, name: "copy" | "check" | "x"): void => {
  button.innerHTML = glyph(name, 14);
};

const answerFor = async (target: HTMLElement): Promise<CopyAnswer | string> => {
  const query = new URLSearchParams({ src: target.dataset["src"] ?? "" });
  if (target.matches("span.tex-src")) query.set("display", target.dataset["display"] ?? "inline");
  else {
    const stem = /\/([0-9a-f]{32})\.svg$/.exec(target.querySelector("img")?.getAttribute("src") ?? "")?.[1];
    if (stem === undefined) return "This figure has no compiled document on the page.";
    query.set("res", stem);
  }
  try {
    const response = await fetch(`/__dev/latex-copy?${query.toString()}`, { headers: headers(), signal: AbortSignal.timeout(15_000) });
    const body: unknown = await response.json().catch(() => null);
    if (response.ok && isCopyAnswer(body)) return body;
    const reason = typeof (body as { reason?: unknown } | null)?.reason === "string" ? (body as { reason: string }).reason : `refused (${response.status})`;
    return reason;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/** A row of the Copy tab: a name, the text (a few lines of it) and the button that copies all of it. */
const copyRow = (label: string, title: string, text: string): HTMLElement => {
  const row = el("div", "dev-lc-row");
  const name = el("span", "dev-lc-label", label);
  const button = el("button", "dev-lc-copy");
  button.type = "button";
  button.title = title;
  button.setAttribute("aria-label", title);
  setGlyph(button, "copy");
  const code = el("pre", "dev-lc-text", text);
  code.tabIndex = 0;
  code.setAttribute("aria-label", `${label}: ${text.split("\n").length} lines`);
  let reset = 0;
  button.addEventListener("click", () => {
    void writeClipboard(text).then((copied) => {
      setGlyph(button, copied ? "check" : "x");
      button.dataset["state"] = copied ? "done" : "failed";
      clearTimeout(reset);
      reset = window.setTimeout(() => { setGlyph(button, "copy"); delete button.dataset["state"]; }, CHECK_MS);
    });
  });
  row.append(name, button, code);
  return row;
};

const openDefinition = async (link: HTMLElement, macro: MacroInfo): Promise<void> => {
  const query = new URLSearchParams({ file: macro.file, line: String(macro.line) });
  const old = link.parentElement?.querySelector(".dev-source-error");
  old?.remove();
  try {
    const response = await fetch(`/__dev/open?${query.toString()}`, { headers: headers(), signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`${response.status} ${(await response.text()).trim()}`);
  } catch (error) {
    link.after(errorBox("The editor did not open.", error instanceof Error ? error.message : String(error)));
  }
};

const macroRow = (macro: MacroInfo): HTMLElement => {
  const row = el("li", "dev-lc-macro");
  const preview = el("span", "dev-lc-preview");
  if (macro.preview === null) preview.textContent = "-";
  else preview.insertAdjacentHTML("beforeend", macro.preview);
  const name = el("code", "dev-lc-name", `\\${macro.name}${macro.args > 0 ? `{${macro.args}}` : ""}`);
  name.title = macro.direct ? "Written in the source" : "Used by another macro in the list";
  const link = el("button", "dev-lc-link", `${macro.file.replace(/^.*\//, "")}:${macro.line}`);
  link.type = "button";
  link.title = `Open ${macro.file} at line ${macro.line}`;
  link.addEventListener("click", () => { void openDefinition(link, macro); });
  row.append(preview, name, link);
  if (!macro.direct) row.dataset["via"] = "macro";
  return row;
};

const copyTab = (answer: CopyAnswer): HTMLElement => {
  const body = el("div", "dev-lc-body");
  body.append(
    copyRow("As written", "Copy the source as written", answer.direct),
    copyRow("Standalone", "Copy a standalone LaTeX document", answer.templated),
  );
  if (answer.packages.length > 0) body.append(el("p", "dev-lc-note", `TeX Live packages: ${answer.packages.join(", ")}`));
  return body;
};

const macrosTab = (answer: CopyAnswer): HTMLElement => {
  if (answer.macros.length === 0) return el("p", "dev-lc-note", "No forest macros are used.");
  const list = el("ul", "dev-lc-macros");
  list.append(...answer.macros.map(macroRow));
  return list;
};

/** Where a target is drawn: a formula's own box (the wrapping span's line box is not what the eye sees), else the element's. */
const rectOf = (target: HTMLElement): DOMRect => (target.querySelector(".katex-display, .katex") ?? target).getBoundingClientRect();

const place = (): void => {
  if (panel === null || anchor === null) return;
  const rect = rectOf(anchor);
  if (rect.bottom < 0 || rect.top > window.innerHeight) { closePanel(); return; }
  const box = panel.getBoundingClientRect();
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - box.width - 8));
  const below = rect.bottom + 6;
  const top = below + box.height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - box.height - 6);
  panel.style.insetInlineStart = `${left}px`;
  panel.style.insetBlockStart = `${top}px`;
};

const closePanel = (): void => {
  panel?.hidePopover();
  panel?.remove();
  panel = null;
  anchor = null;
  hideTrigger();
};

const buildPanel = (answer: CopyAnswer): HTMLElement => {
  const root = el("div", "dev-lc");
  root.setAttribute("popover", "manual");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "LaTeX copy");
  const tabs = el("div", "dev-lc-tabs");
  tabs.setAttribute("role", "tablist");
  const content = el("div", "dev-lc-content");
  const show = (tab: Tab): void => {
    for (const button of tabs.querySelectorAll<HTMLElement>("[role=tab]")) button.setAttribute("aria-selected", String(button.dataset["tab"] === tab));
    content.replaceChildren(tab === "copy" ? copyTab(answer) : macrosTab(answer));
    place();
  };
  for (const [tab, label] of [["copy", "Copy"], ["macros", `Macros ${answer.macros.length}`]] as const) {
    const button = el("button", "dev-lc-tab", label);
    button.type = "button";
    button.setAttribute("role", "tab");
    button.dataset["tab"] = tab;
    button.addEventListener("click", () => { show(tab); });
    tabs.append(button);
  }
  const close = el("button", "dev-lc-close");
  close.type = "button";
  close.title = "Close";
  close.setAttribute("aria-label", "Close");
  close.innerHTML = glyph("x", 14);
  close.addEventListener("click", closePanel);
  tabs.append(close);
  root.append(tabs, content);
  show("copy");
  return root;
};

const openPanel = async (target: HTMLElement): Promise<void> => {
  closePanelOnly();
  trigger?.setAttribute("aria-busy", "true");
  const answer = await answerFor(target);
  trigger?.removeAttribute("aria-busy");
  const root = typeof answer === "string"
    ? (() => { const box = el("div", "dev-lc"); box.setAttribute("popover", "manual"); box.append(errorBox("No LaTeX copy.", answer)); return box; })()
    : buildPanel(answer);
  document.body.append(root);
  panel = root;
  anchor = target;
  root.showPopover();
  place();
  (root.querySelector<HTMLElement>(".dev-lc-copy") ?? root).focus({ preventScroll: true });
};

const closePanelOnly = (): void => {
  panel?.hidePopover();
  panel?.remove();
  panel = null;
};

const ensureTrigger = (): HTMLButtonElement => {
  if (trigger !== null) return trigger;
  // The code blocks' copy button (theme/css/features/code-block.css), so both read as one control.
  const button = el("button", "dev-lc-trigger code-copy-btn");
  button.type = "button";
  button.setAttribute("popover", "manual");
  button.title = "Copy LaTeX";
  button.setAttribute("aria-label", "Copy LaTeX");
  setGlyph(button, "copy");
  button.addEventListener("click", () => { if (anchor !== null) void openPanel(anchor); });
  button.addEventListener("pointerenter", () => { clearTimeout(leaveTimer); });
  button.addEventListener("pointerleave", scheduleHide);
  document.body.append(button);
  trigger = button;
  return button;
};

/** What a block draws: the formula's lines (not .katex-html, which fills the frame's width) or the figure's image; the part of the frame a button must not cover. */
const drawnRect = (target: HTMLElement): DOMRect => {
  const parts = [...target.querySelectorAll(".katex-html .base, img")].map((part) => part.getBoundingClientRect());
  if (parts.length === 0) return target.getBoundingClientRect();
  return new DOMRect(
    Math.min(...parts.map((r) => r.left)), Math.min(...parts.map((r) => r.top)),
    Math.max(...parts.map((r) => r.right)) - Math.min(...parts.map((r) => r.left)),
    Math.max(...parts.map((r) => r.bottom)) - Math.min(...parts.map((r) => r.top)),
  );
};

/**
 * Where the button goes, in viewport px. A tall block has it inside its top end, where a code block has its button
 * (display math's frame is its .katex-display). A block about one line high has no room for that without covering
 * its own line or the text above, so the button sits at its inline end, centred on it: inside the frame when the
 * drawing leaves room there, else just past the drawing.
 */
const buttonPlace = (target: HTMLElement): { top: number; left: number } => {
  const frame = (target.querySelector(".katex-display") ?? target).getBoundingClientRect();
  const maxLeft = window.innerWidth - BUTTON;
  if (frame.height >= 2 * BUTTON) return { top: frame.top + INSET, left: Math.min(frame.right - INSET - BUTTON, maxLeft) };
  const inside = frame.right - INSET - BUTTON;
  const past = drawnRect(target).right + BESIDE;
  return { top: frame.top + (frame.height - BUTTON) / 2, left: Math.min(Math.max(inside, past), maxLeft) };
};

/**
 * An editor standing in for the target hides it (display: none) without the pointer leaving it, so no pointerout
 * comes and the button stayed where the drawing had been, over the editor's own controls (TASK-18.7). A button
 * belongs to a target that is drawn: when the target stops being, the button goes.
 */
const anchorWatch = new ResizeObserver(() => {
  if (anchor !== null && anchor.getClientRects().length === 0) hideTrigger();
});

const showTrigger = (target: HTMLElement): void => {
  if (window.__sourceEdit?.busy() === true) return;
  const button = ensureTrigger();
  if (anchor !== target) {
    if (anchor !== null) anchorWatch.unobserve(anchor);
    anchorWatch.observe(target);
  }
  anchor = target;
  const { top, left } = buttonPlace(target);
  button.style.insetBlockStart = `${top}px`;
  button.style.insetInlineStart = `${left}px`;
  if (!button.matches(":popover-open")) button.showPopover();
};

function hideTrigger(): void {
  clearTimeout(leaveTimer);
  if (panel !== null) return;
  if (trigger?.matches(":popover-open") === true) trigger.hidePopover();
}

function scheduleHide(): void {
  clearTimeout(leaveTimer);
  leaveTimer = window.setTimeout(hideTrigger, LEAVE_MS);
}

const isTrigger = (node: EventTarget | null): boolean => trigger !== null && node === trigger;

const targetOf = (node: EventTarget | null): HTMLElement | null =>
  node instanceof Element ? node.closest<HTMLElement>(TARGETS) : null;

export const initLatexCopy = (): void => {
  addStyles(`
/* Its look is .code-copy-btn's; here only what a top-layer popover needs. */
.dev-lc-trigger {
  position: fixed; inset: auto; margin: 0; box-sizing: border-box; overflow: visible;
  inline-size: ${BUTTON}px; block-size: ${BUTTON}px; display: none; place-items: center;
}
.dev-lc-trigger:popover-open { display: grid; }
.dev-lc-trigger[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.dev-lc-trigger svg, .dev-lc button svg { flex: none; inline-size: 14px; block-size: 14px; }
.dev-lc {
  position: fixed; inset: auto; margin: 0; padding: 0; box-sizing: border-box;
  inline-size: min(40rem, calc(100vw - 16px)); max-block-size: min(32rem, 70vh); overflow: auto; overscroll-behavior: contain;
  border: 1px solid color-mix(in srgb, var(--text-color, #1b1b21) 30%, transparent); border-radius: var(--radius-md, 6px);
  background: var(--bg-color, #fff); color: var(--text-color, #1b1b21);
  font: 0.8125rem/1.45 system-ui, sans-serif;
}
.dev-lc:not(:popover-open) { display: none; }
.dev-lc > .dev-source-error { margin: 8px; }
.dev-lc-tabs {
  position: sticky; inset-block-start: 0; display: flex; align-items: center; gap: 4px; padding: 4px 6px;
  background: var(--bg-color, #fff); border-block-end: 1px solid color-mix(in srgb, var(--text-color, #1b1b21) 18%, transparent);
}
.dev-lc-tab, .dev-lc-close, .dev-lc-copy, .dev-lc-link {
  font: inherit; color: inherit; background: transparent; border: 0; border-radius: var(--radius-md, 4px); cursor: pointer; white-space: nowrap;
}
.dev-lc-tab { padding: 4px 10px; min-block-size: ${BUTTON}px; }
.dev-lc-tab[aria-selected="true"] { font-weight: 600; }
.dev-lc-close { margin-inline-start: auto; inline-size: ${BUTTON}px; block-size: ${BUTTON}px; display: grid; place-items: center; }
.dev-lc-tab:hover, .dev-lc-close:hover, .dev-lc-copy:hover, .dev-lc-link:hover,
.dev-lc-tab:focus-visible, .dev-lc-close:focus-visible, .dev-lc-copy:focus-visible, .dev-lc-link:focus-visible {
  background: color-mix(in srgb, var(--link-color, #174d8b) 14%, transparent);
}
.dev-lc-content { padding: 8px; }
.dev-lc-body { display: grid; gap: 10px; }
.dev-lc-row { display: grid; grid-template-columns: 1fr max-content; gap: 4px 8px; align-items: center; }
.dev-lc-label { font-weight: 600; }
.dev-lc-copy { inline-size: ${BUTTON}px; block-size: ${BUTTON}px; display: grid; place-items: center; }
.dev-lc-copy[data-state="failed"] { color: var(--danger-color, #b3261e); }
.dev-lc-text {
  grid-column: 1 / -1; margin: 0; padding: 6px 8px; max-block-size: 9rem; overflow: auto; white-space: pre; tab-size: 2;
  font: 0.75rem/1.4 var(--font-mono, ui-monospace, monospace);
  border-radius: var(--radius-md, 4px); background: color-mix(in srgb, var(--text-color, #1b1b21) 6%, var(--bg-color, #fff));
}
.dev-lc-note { margin: 0; color: color-mix(in srgb, var(--text-color, #1b1b21) 72%, var(--bg-color, #fff)); }
.dev-lc-macros { list-style: none; margin: 0; padding: 0; display: grid; gap: 0; }
.dev-lc-macro {
  display: grid; grid-template-columns: minmax(4rem, 1fr) max-content max-content; gap: 8px; align-items: center;
  padding: 4px 4px; min-block-size: 28px;
}
.dev-lc-macro[data-via] .dev-lc-name { opacity: 0.75; }
.dev-lc-preview { min-inline-size: 0; overflow-x: auto; }
.dev-lc-name { font: 0.75rem/1.3 var(--font-mono, ui-monospace, monospace); }
.dev-lc-link { padding: 2px 6px; min-block-size: ${BUTTON}px; font: 0.75rem/1.3 var(--font-mono, ui-monospace, monospace); text-decoration: underline dashed; text-underline-offset: 3px; }
.dev-lc button:focus-visible, .dev-lc-trigger:focus-visible, .dev-lc-text:focus-visible { outline: 2px solid var(--link-color, #174d8b); outline-offset: 1px; }
`);
  document.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const target = targetOf(event.target);
    if (target === null || panel !== null) return;
    clearTimeout(leaveTimer);
    showTrigger(target);
  });
  document.addEventListener("pointerout", (event) => {
    if (targetOf(event.target) !== null && targetOf(event.relatedTarget) === null && !isTrigger(event.relatedTarget)) scheduleHide();
  });
  document.addEventListener("pointerdown", (event) => {
    if (panel !== null && event.target instanceof Node && !panel.contains(event.target) && !isTrigger(event.target)) closePanel();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && panel !== null) { event.stopPropagation(); closePanel(); }
  }, true);
  window.addEventListener("scroll", () => { if (panel === null) hideTrigger(); else place(); }, { passive: true, capture: true });
  window.addEventListener("resize", () => { if (panel !== null) place(); });
  window.addEventListener(CONTENT_SWAPPED, closePanel);
};
