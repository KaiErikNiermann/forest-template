import "@appulsauce/ninja-keys";
import "katex";
import { initMarginComments, teardownMarginComments } from "./margin-comments";
import { refreshTocFloat, setupTocFloat } from "./toc-float";
import { matchByMarkup } from "./figure-carry";
import { entryLabel, isTopTree, type ForestEntry } from "./forest-entry";
import { refreshTocCurrent, setupTocCurrent } from "./toc-current";
import { refreshTocExpand, setupTocExpand } from "./toc-expand";
import { setupBreadcrumbPath } from "./breadcrumb-path";
import { restoreOpen, snapshotOpen } from "./details-state";
import { hydrateFootnotes, setupFootnotes } from "./footnotes";

import autoRenderMath from "katex/contrib/auto-render";
import hljs from "highlight.js/lib/core";
import type { LanguageFn } from "highlight.js";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import xml from "highlight.js/lib/languages/xml";
import { HLJS_LANGUAGE_NAMES, type HljsLanguageName } from "./code-languages";
import { highlightLean, LEAN_LANGUAGES } from "./lean-highlight";
import { hidePopover, showPopover } from "./popover";
import { initNotation, resetNotationRegistry } from "./notation";
import { initSourceLinks } from "./source-links";
import { initTwoslash } from "./twoslash";
import {
  KATEX_MACROS,
  MATH_DELIMITERS,
  MATH_IGNORED_TAGS,
  katexStrict,
  katexTrust,
} from "./katex-config";

type Theme = "light" | "dark";
type LanguageRegistration = [string, LanguageFn];

interface NinjaActionItem {
  id: string;
  title: string;
  section: string;
  hotkey?: string;
  icon?: string;
  handler: () => void;
}

// The <ninja-keys> custom element (from the "@appulsauce/ninja-keys" package); we only assign
// its `data`.
interface NinjaKeysElement extends HTMLElement {
  data: NinjaActionItem[];
}

const LANGUAGE_GRAMMARS: Record<HljsLanguageName, LanguageFn> = {
  javascript,
  js: javascript,
  typescript,
  ts: typescript,
  python,
  py: python,
  bash,
  sh: bash,
  json,
  xml,
  html: xml,
};

for (const name of HLJS_LANGUAGE_NAMES) {
  try {
    hljs.registerLanguage(name, LANGUAGE_GRAMMARS[name]);
  } catch (error) {
    console.warn("Failed to register language", name, error);
  }
}

// Lucide icons (https://lucide.dev) — official SVG output, not handrolled.
const COPY_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-copy"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
const CHECK_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-check"><path d="M20 6 9 17l-5-5"/></svg>';
const EXPAND_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-maximize-2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/></svg>';
const COPY_PLUS_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-copy-plus"><line x1="15" x2="15" y1="12" y2="18"/><line x1="12" x2="18" y1="15" y2="15"/><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
const CLOSE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
type Segment =
  | { kind: "kept"; text: string }
  | { kind: "stub"; leader: string; summary: string };

// Matches a line containing the literal `forester-ignore: start|end` with an optional
// `(summary)` payload. Captures the comment leader (whatever appears before the keyword
// on the line) so the rendered stub mirrors the source's comment syntax.
const MARKER_RE = /^(.*?)forester-ignore:\s*(start|end)(?:\s*\(([^)]*)\))?\s*$/;

const parseIgnoreMarkers = (source: string): Segment[] | null => {
  const lines = source.split("\n");
  const segments: Segment[] = [];
  let keptBuf: string[] = [];
  let inIgnore = false;
  let currentLeader = "//";
  let currentSummary = "";

  const flushKept = (): void => {
    if (keptBuf.length > 0) {
      segments.push({ kind: "kept", text: keptBuf.join("\n") });
      keptBuf = [];
    }
  };

  for (const line of lines) {
    const m = MARKER_RE.exec(line);
    if (!m) {
      if (!inIgnore) keptBuf.push(line);
      continue;
    }
    const [, prefixRaw, kind, summary] = m;
    if (kind === "start") {
      if (inIgnore) return null; // nested start — treat as malformed
      flushKept();
      inIgnore = true;
      currentLeader = (prefixRaw ?? "").replace(/\s+$/, "") || "//";
      currentSummary = (summary ?? "").trim();
    } else {
      if (!inIgnore) return null; // end without start — malformed
      segments.push({ kind: "stub", leader: currentLeader, summary: currentSummary });
      inIgnore = false;
    }
  }

  if (inIgnore) return null; // unterminated start
  flushKept();
  return segments;
};

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const detectLanguage = (codeEl: HTMLElement, preEl: HTMLElement): string | null => {
  const fromClass = (el: HTMLElement): string | null => {
    for (const cls of el.classList) {
      if (cls.startsWith("language-")) return cls.slice("language-".length);
    }
    return null;
  };
  return fromClass(codeEl) ?? fromClass(preEl);
};

const highlightSegment = (text: string, language: string | null): string => {
  // Lean goes through the official TextMate grammar (lean-highlight.ts).
  if (language && LEAN_LANGUAGES.has(language)) return highlightLean(text);
  if (language && hljs.getLanguage(language)) {
    try {
      return hljs.highlight(text, { language, ignoreIllegals: true }).value;
    } catch (error) {
      console.warn("Highlight error", error);
    }
  }
  return escapeHtml(text);
};

const copyToClipboard = async (
  text: string,
  btn: HTMLButtonElement,
  originalIcon: string,
): Promise<void> => {
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    console.warn("Copy failed", error);
    return;
  }
  btn.innerHTML = CHECK_ICON_SVG;
  btn.classList.add("copied");
  const prev = (btn as { _resetTimer?: ReturnType<typeof setTimeout> })._resetTimer;
  if (prev) clearTimeout(prev);
  (btn as { _resetTimer?: ReturnType<typeof setTimeout> })._resetTimer = setTimeout(() => {
    btn.innerHTML = originalIcon;
    btn.classList.remove("copied");
  }, 1500);
};

const makeIconButton = (
  iconSvg: string,
  label: string,
  className: string,
  onClick: (btn: HTMLButtonElement) => void,
): HTMLButtonElement => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.setAttribute("aria-label", label);
  btn.title = label;
  btn.innerHTML = iconSvg;
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick(btn);
  });
  return btn;
};

// ---------------------------------------------------------------------------
// Modal for expanded code view
// ---------------------------------------------------------------------------

interface ModalRefs {
  root: HTMLDivElement;
  panel: HTMLDivElement;
  pre: HTMLPreElement;
  code: HTMLElement;
  langLabel: HTMLSpanElement;
  copyBtn: HTMLButtonElement;
}

let modalRefs: ModalRefs | null = null;
let lastFocused: HTMLElement | null = null;

const renderLineNumbers = (highlightedHtml: string): string => {
  // Split the highlighted HTML on newlines and wrap each line in a .code-line span.
  // hljs's emitted spans never straddle newlines, so a literal "\n" split is safe.
  const trimmed = highlightedHtml.replace(/\n$/, "");
  return trimmed
    .split("\n")
    .map((line) => `<span class="code-line">${line || " "}</span>`)
    .join("");
};

const ensureModal = (): ModalRefs => {
  if (modalRefs?.root.isConnected) return modalRefs;

  const root = document.createElement("div");
  root.className = "code-modal";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.hidden = true;

  const backdrop = document.createElement("div");
  backdrop.className = "code-modal__backdrop";

  const panel = document.createElement("div");
  panel.className = "code-modal__panel";

  const bar = document.createElement("header");
  bar.className = "code-modal__bar";

  const langLabel = document.createElement("span");
  langLabel.className = "code-modal__lang";

  const copyBtn = makeIconButton(
    COPY_ICON_SVG,
    "Copy code",
    "code-copy-btn code-modal__copy",
    (btn) => {
      const text = modalRefs?.code.textContent ?? "";
      void copyToClipboard(text.replace(/\n$/, ""), btn, COPY_ICON_SVG);
    },
  );

  const closeBtn = makeIconButton(CLOSE_ICON_SVG, "Close", "code-copy-btn code-modal__close", () => {
    closeModal();
  });

  bar.append(langLabel, copyBtn, closeBtn);

  const pre = document.createElement("pre");
  pre.className = "code-block code-modal__pre";
  const code = document.createElement("code");
  pre.append(code);

  panel.append(bar, pre);
  root.append(backdrop, panel);
  document.body.append(root);

  backdrop.addEventListener("click", () => closeModal());
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });

  modalRefs = { root, panel, pre, code, langLabel, copyBtn };
  return modalRefs;
};

const openCodeModal = (language: string | null, fullSource: string, opener: HTMLElement): void => {
  const refs = ensureModal();
  const lang = language ?? "text";
  refs.langLabel.textContent = lang;
  refs.pre.className = `code-block code-modal__pre language-${lang}`;
  refs.code.className = `language-${lang}`;
  refs.code.innerHTML = renderLineNumbers(highlightSegment(fullSource, language));
  refs.root.hidden = false;
  document.documentElement.classList.add("code-modal-open");
  lastFocused = opener;
  // Defer focus to next tick so the dialog is actually rendered.
  setTimeout(() => refs.root.focus(), 0);
  refs.root.tabIndex = -1;
};

const closeModal = (): void => {
  if (!modalRefs) return;
  modalRefs.root.hidden = true;
  document.documentElement.classList.remove("code-modal-open");
  if (lastFocused) {
    lastFocused.focus();
    lastFocused = null;
  }
};

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modalRefs && !modalRefs.root.hidden) closeModal();
});

// ---------------------------------------------------------------------------
// Code-block orchestration
// ---------------------------------------------------------------------------

const buildToolbar = (
  pre: HTMLPreElement,
  visibleText: string,
  fullSource: string | null,
  language: string | null,
): void => {
  if (pre.querySelector(":scope > .code-toolbar")) return;

  const toolbar = document.createElement("div");
  toolbar.className = "code-toolbar";

  const copyVisible = makeIconButton(
    COPY_ICON_SVG,
    fullSource ? "Copy visible code" : "Copy code",
    "code-copy-btn",
    (btn) => void copyToClipboard(visibleText.replace(/\n$/, ""), btn, COPY_ICON_SVG),
  );

  if (fullSource) {
    const copyFull = makeIconButton(
      COPY_PLUS_ICON_SVG,
      "Copy full code (including hidden sections)",
      "code-copy-btn",
      (btn) => void copyToClipboard(fullSource.replace(/\n$/, ""), btn, COPY_PLUS_ICON_SVG),
    );

    const expand = makeIconButton(EXPAND_ICON_SVG, "Show full code", "code-copy-btn", () => {
      openCodeModal(language, fullSource, expand);
    });

    toolbar.append(expand, copyFull, copyVisible);
  } else {
    toolbar.append(copyVisible);
  }

  pre.append(toolbar);
};

const processCodeBlock = (pre: HTMLPreElement): void => {
  const code = pre.querySelector<HTMLElement>("code");
  if (!code) return;
  if (code.dataset.highlighted === "true") return;

  const language = detectLanguage(code, pre);
  const source = code.textContent ?? "";

  const segments = parseIgnoreMarkers(source);

  if (segments && segments.some((s) => s.kind === "stub")) {
    // Expandable path: render kept segments highlighted, stubs as muted spans.
    const parts: string[] = [];
    for (const segment of segments) {
      const seg = segment;
      if (seg.kind === "kept") {
        parts.push(highlightSegment(seg.text, language));
      } else {
        const text = seg.summary ? `${seg.leader} ${seg.summary}` : `${seg.leader} ...`;
        parts.push(`<span class="code-stub">${escapeHtml(text)}</span>`);
      }
    }
    code.innerHTML = parts.join("\n");
    code.dataset.highlighted = "true";
    pre.dataset.fullSource = source;
    const visible = segments
      .map((s) => (s.kind === "kept" ? s.text : (s.summary ? `${s.leader} ${s.summary}` : `${s.leader} ...`)))
      .join("\n");
    buildToolbar(pre, visible, source, language);
    return;
  }

  // Plain path: behave like before.
  try {
    if (language && LEAN_LANGUAGES.has(language)) {
      code.innerHTML = highlightLean(source);
      code.classList.add("hljs");
    } else if (language && hljs.getLanguage(language)) {
      hljs.highlightElement(code);
    }
    code.dataset.highlighted = "true";
  } catch (error) {
    console.warn("Highlight error", error);
  }
  buildToolbar(pre, source, null, language);
};

/**
 * Draw a code block whose body was just replaced (the dev editor, TASK-1.33.6) as the page draws
 * it on load: drop what a first pass added and run the same pass again.
 */
const rehighlightCodeBlock = (pre: HTMLElement): void => {
  const code = pre.querySelector<HTMLElement>("code");
  if (!(pre instanceof HTMLPreElement) || code === null || pre.classList.contains("twoslash")) return;
  pre.querySelector(":scope > .code-toolbar")?.remove();
  delete code.dataset["highlighted"];
  code.classList.remove("hljs");
  void languagesReady.then(() => { processCodeBlock(pre); });
};

const processAllCodeBlocks = (root: Element): void => {
  // A Twoslash block (the twoslash build stage) arrives highlighted by Shiki, with popups inside it: highlight.js would flatten them.
  for (const pre of root.querySelectorAll<HTMLPreElement>("pre.code-block:not(.twoslash)")) processCodeBlock(pre);
  // Fallback: any pre>code without .code-block (rare) still gets plain highlighting.
  for (const block of root.querySelectorAll<HTMLElement>("pre:not(.code-block) code")) {
    if (block.dataset.highlighted === "true" || block.closest("pre.twoslash") !== null) continue;
    try {
      const pre = block.parentElement;
      const language = pre instanceof HTMLElement ? detectLanguage(block, pre) : null;
      if (language && LEAN_LANGUAGES.has(language)) {
        block.innerHTML = highlightLean(block.textContent ?? "");
        block.classList.add("hljs");
      } else {
        hljs.highlightElement(block);
      }
      block.dataset.highlighted = "true";
    } catch (error) {
      console.warn("Highlight error", error);
    }
  }
};

const partition = <T,>(array: T[], predicate: (item: T) => boolean): [T[], T[]] => {
  return array.reduce<[T[], T[]]>(
    ([pass, fail], elem) => (predicate(elem) ? [[...pass, elem], fail] : [pass, [...fail, elem]]),
    [[], []]
  );
};

const THEME_KEY = "forester-theme" as const;

const getBaseUrl = (): string => {
  const base = document.documentElement?.dataset?.baseUrl ?? "/";
  return base.endsWith("/") ? base : `${base}/`;
};

const getForestJsonUrl = (): string => `${getBaseUrl()}forest.json`;

const applyTheme = (theme: Theme): void => {
  // Carrier lives on <html> (:root) — matches the anti-FOUC <head> bootstrap and the
  // `:root[data-theme]` CSS. The toggle icon is CSS-driven off this same attribute,
  // and color-scheme keeps the UA canvas/scrollbars in sync with the theme.
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  // ninja-keys ships a built-in dark palette gated behind a `dark` class; keep
  // it in sync with the site theme so the command palette isn't stuck light.
  document.querySelector("ninja-keys")?.classList.toggle("dark", theme === "dark");
};

const getStoredTheme = (): Theme | null => {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === "dark" || stored === "light" ? stored : null;
  } catch {
    return null;
  }
};

const storeTheme = (theme: Theme): void => {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore storage failures
  }
};

/**
 * Auto-number citation links.
 * Finds all links with class "citation" or links pointing to Reference trees,
 * and numbers them sequentially [1], [2], etc. Each unique reference gets
 * the same number throughout the document.
 */
const numberCitations = (): void => {
  const citationMap = new Map<string, number>();
  let counter = 1;

  // Find all citation links - either explicitly marked with .citation class
  // or links whose title contains "Reference" (indicating a reference tree)
  const citationLinks = document.querySelectorAll<HTMLAnchorElement>(
    'a.citation, span.link.local a[title*="Reference"], span.citation a'
  );

  for (const link of citationLinks) {
    const href = link.getAttribute("href");
    if (!href) continue;

    // Use the href as the unique key for the reference
    const refKey = href.replace(/#.*$/, ""); // Strip any anchor

    if (!citationMap.has(refKey)) {
      citationMap.set(refKey, counter++);
    }

    const citationNumber = citationMap.get(refKey)!;
    // Only replace if the link text looks like it's meant to be a citation
    // (contains brackets or is just a number)
    const currentText = link.textContent?.trim() || "";
    if (
      currentText.startsWith("[") ||
      /^\d+$/.test(currentText) ||
      /^\[\d+\]$/.test(currentText) ||
      link.closest(".citation")
    ) {
      link.textContent = `[${citationNumber}]`;
    }
  }
};

/**
 * Hydrate \symref preview popovers with the body of their matching \symdef.
 * Each \symref renders as <span class="symref"><a data-sym="id">name</a>
 * <span class="symref-preview"></span></span>; the matching \symdef anchor
 * has id="sym-{id}". Same-tree lookup only — cross-tree symbol documentation
 * is what \notation + notation.ts do instead.
 *
 * The popover itself now lives on <body> and is shared with \notation (see
 * popover.ts), so the per-instance <span class="symref-preview"> the macro
 * emits is resolved, cached, and then removed. The authoring API is unchanged.
 *
 * `renderMath` is required because the body is captured before KaTeX runs and
 * injected after it: a \symdef description routinely contains #{…}, which would
 * otherwise sit in the popover as literal `\(G\)`.
 */
const hydratedSymrefs = new WeakSet<HTMLElement>();

const hydrateSymrefs = (root: Element, renderMath: (el: HTMLElement) => void): void => {
  const symrefs = root.querySelectorAll<HTMLElement>(".symref");
  for (const symref of symrefs) {
    const slot = symref.querySelector<HTMLElement>(":scope > .symref-preview");
    const link = symref.querySelector<HTMLElement>("a[data-sym]");
    const id = link?.dataset.sym;
    if (!link || !id || hydratedSymrefs.has(symref)) continue;
    hydratedSymrefs.add(symref);

    const def = document.getElementById(`sym-${id}`);
    const html = def ? def.innerHTML : `unresolved: ${id}`;
    slot?.remove();

    const open = (): void =>
      showPopover(symref, html, {
        ...(def ? {} : { missing: true }),
        onContent: renderMath,
      });
    symref.addEventListener("mouseenter", open);
    symref.addEventListener("focusin", open);
    symref.addEventListener("mouseleave", () => hidePopover());
    symref.addEventListener("focusout", () => hidePopover());
  }
};

/**
 * d3 figures are bundled into output/notes/d3-assets/figures.js (the d3-figures
 * build stage). That bundle is heavy (d3 ≈ 90 KB gzip), so only fetch it on
 * pages that actually contain a figure. The bundle auto-mounts on import.
 */
const D3_FIGURES = "[data-d3], [data-d3-inline]";

/**
 * The figures as the build emitted them, recorded before the runtime renders
 * into them: a content swap compares a live figure to the rebuilt page's copy
 * by this markup, and the live element's own HTML no longer says what it was.
 */
const builtFigureMarkup = new WeakMap<HTMLElement, string>();

const initD3Figures = (root: Element): void => {
  const figures = root.querySelectorAll<HTMLElement>(D3_FIGURES);
  if (figures.length === 0) return;
  for (const figure of figures) {
    if (!builtFigureMarkup.has(figure)) builtFigureMarkup.set(figure, figure.outerHTML);
  }
  // Built at runtime so esbuild treats it as an external dynamic import rather
  // than trying to resolve/bundle it at build time. The bundle mounts every
  // figure of the page the first time it loads; the import is cached after
  // that, so later content is mounted through the host the bundle registered.
  const bundleUrl = `${getBaseUrl()}d3-assets/figures.js`;
  import(bundleUrl)
    .then(() => window.__foresterD3?.mountWithin(root))
    .catch((error) => console.error("Failed to load d3 figures bundle", error));
};

/**
 * KaTeX settings, shared by the page pass and by content injected into the
 * popover (a symbol's documentation is itself forester content, so its summary
 * can contain math that has to be rendered with the same macros and delimiters).
 */
const renderMath = (el: HTMLElement): void => {
  autoRenderMath(el, {
    delimiters: [...MATH_DELIMITERS],
    ignoredTags: [...MATH_IGNORED_TAGS],
    macros: { ...KATEX_MACROS },
    trust: katexTrust,
    strict: katexStrict,
    errorCallback: recordMathFailure,
  });
};

/**
 * auto-render's failure path drops the raw TeX into the page as plain text and
 * calls this — by default `console.error`, one line per failure, which is easy
 * to scroll past. Collect instead, so the load handler can report the whole set
 * at once and `src/build/stages/katex-check.ts` has a runtime counterpart.
 */
interface MathFailure {
  readonly tex: string;
  readonly message: string;
}

const mathFailures: MathFailure[] = [];

/** Start a hydration pass from a clean slate: failures and the badge belong to one pass. */
const resetMathFailures = (): void => {
  mathFailures.length = 0;
  delete (window as Window & { __katexFailures?: readonly MathFailure[] }).__katexFailures;
  document.querySelector(".katex-failure-badge")?.remove();
};

const recordMathFailure = (message: string, error: unknown): void => {
  const tex = /Failed to parse `([\s\S]*)` with $/.exec(message)?.[1] ?? message;
  mathFailures.push({
    tex,
    message: error instanceof Error ? error.message : String(error),
  });
};

/**
 * Report once, after every renderMath pass the load handler triggers. A badge is
 * shown only on localhost: on the published site the console group is enough,
 * and a floating box over the content would be worse than the bug it reports.
 */
const reportMathFailures = (): void => {
  // Formulas are rendered at build time (src/build/render/math.ts); one
  // KaTeX could not parse is a .katex-error span holding its source, with the
  // message as its title.
  for (const el of document.querySelectorAll<HTMLElement>(".katex-error")) {
    mathFailures.push({ tex: el.textContent ?? "", message: el.title });
  }
  if (mathFailures.length === 0) return;
  const w = window as Window & { __katexFailures?: readonly MathFailure[] };
  w.__katexFailures = [...mathFailures];

  console.group(`KaTeX: ${mathFailures.length} formula(s) failed to render on this page`);
  for (const { tex, message } of mathFailures) console.error(`${message}\n  in: ${tex}`);
  console.groupEnd();

  if (globalThis.location.hostname !== "localhost" && globalThis.location.hostname !== "127.0.0.1") {
    return;
  }
  const badge = document.createElement("div");
  badge.className = "katex-failure-badge";
  badge.textContent = `${mathFailures.length} math error${mathFailures.length === 1 ? "" : "s"}`;
  badge.title = mathFailures.map((f) => `${f.message}\n  in: ${f.tex}`).join("\n\n");
  badge.addEventListener("click", () => badge.remove());
  document.body.append(badge);
};

/**
 * Register the project's own languages. The build writes
 * output/notes/extra-languages.js (the extra-languages stage): an empty list
 * unless the forest has a highlight/extra-languages.ts. Built at runtime so
 * esbuild leaves it as an external dynamic import.
 */
const registerExtraLanguages = async (): Promise<void> => {
  try {
    const url = `${getBaseUrl()}extra-languages.js`;
    const module = (await import(url)) as { default: readonly LanguageRegistration[] };
    for (const [name, lang] of module.default) hljs.registerLanguage(name, lang);
  } catch (error) {
    console.warn("Failed to load extra highlight languages", error);
  }
};

/** Resolves once the project's languages are registered; code blocks wait on it. */
let languagesReady: Promise<void> = Promise.resolve();

const openAllDetailsAbove = (element: Element | null): void => {
  let cursor: Element | null = element;
  while (cursor) {
    if (cursor instanceof HTMLDetailsElement) {
      cursor.open = true;
    }
    cursor = cursor.parentElement;
  }
};

/** A click on a TOC-style `span[data-target="#id"]` opens the details above its target and jumps there. */
const jumpToSubtree = (evt: MouseEvent): void => {
  const target = evt.target;
  if (!(target instanceof HTMLElement) || target.tagName === "A") {
    return;
  }

  const link = target.closest<HTMLElement>("span[data-target^='#']");
  const selector = link?.dataset.target;
  if (!selector) {
    return;
  }
  const tree = document.querySelector<HTMLElement>(selector);
  if (!tree) {
    return;
  }

  openAllDetailsAbove(tree);
  window.location.assign(selector);
};

/** Theme toggle, following the OS until a choice is stored. */
const setupTheme = (): void => {
  const themeToggle = document.getElementById("theme-toggle");
  let prefersDark: MediaQueryList | null;
  try {
    prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
  } catch {
    prefersDark = null;
  }

  const storedTheme = getStoredTheme();
  const systemTheme: Theme = prefersDark && prefersDark.matches ? "dark" : "light";
  // Explicit choice wins; otherwise follow the OS. (Mirrors the <head> bootstrap.)
  const initialTheme: Theme = storedTheme ?? systemTheme;
  applyTheme(initialTheme);

  if (themeToggle instanceof HTMLElement) {
    themeToggle.addEventListener("click", () => {
      const nextTheme: Theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      applyTheme(nextTheme);
      storeTheme(nextTheme);
    });
  }

  const onSchemeChange = (evt: MediaQueryListEvent): void => {
    if (!getStoredTheme()) applyTheme(evt.matches ? "dark" : "light");
  };
  if (prefersDark?.addEventListener) {
    prefersDark.addEventListener("change", onSchemeChange);
  } else {
    // eslint-disable-next-line sonarjs/deprecation -- legacy Safari <14 fallback: matchMedia only had addListener
    prefersDark?.addListener?.(onSchemeChange);
  }
};

/**
 * Everything bound to the document, the window or the page's own chrome. It runs
 * once per page load, however many times the content is swapped afterwards.
 */
const setupOnce = (): void => {
  // Highlight once the project's languages are registered; the rest of the page
  // does not wait for them.
  languagesReady = registerExtraLanguages();
  setupTocFloat();
  setupTocCurrent();
  setupTocExpand();
  setupFootnotes();
  initTwoslash();
  setupTheme();
  // One delegated listener covers the TOC, its floating clone and any content swapped in.
  document.addEventListener("click", jumpToSubtree);
  initializeNinjaKeys();
};

/**
 * Enhance `root` and the page state derived from it. Safe to run again on
 * content that was just inserted: every binding is guarded per element, and the
 * document-wide passes (citation numbers, the TOC, the failure report) start from scratch.
 */
const hydrate = (root: Element): void => {
  resetMathFailures();
  void languagesReady.then(() => { processAllCodeBlocks(root); });
  hydrateSymrefs(root, renderMath);
  initD3Figures(root);
  initMarginComments();
  // Before the panel clones the TOC, so the clone starts with the trees' state.
  refreshTocExpand();
  refreshTocFloat();
  refreshTocCurrent();
  hydrateFootnotes(root);
  // The trail's path control, if this page has one; wired once per control, so a swapped-in trail gets its own.
  setupBreadcrumbPath();
  // Math is HTML from the build; this pass only catches delimiters in content
  // that did not come through it, and finds nothing on a built page.
  renderMath(root instanceof HTMLElement ? root : document.body);

  // Documented symbols only exist once KaTeX has rendered — \notation's marker
  // becomes a [data-notation] span in KaTeX's output, not in the source HTML.
  void initNotation(getBaseUrl(), renderMath, root);

  // Give each header's source button its href (editor on localhost, code host
  // otherwise). Independent of KaTeX; the buttons are in the rendered HTML.
  void initSourceLinks(getBaseUrl(), root);

  // Number citations after math rendering
  numberCitations();

  // Every renderMath pass above has run, so the failure set is complete.
  reportMathFailures();
};

/**
 * Move the live figures whose built markup the rebuilt page repeats into
 * `incoming`, in place of their fresh copies, so they keep running untouched.
 */
const carryOverFigures = (current: Element, incoming: Element): void => {
  const live = [...current.querySelectorAll<HTMLElement>(D3_FIGURES)].filter((el) => builtFigureMarkup.has(el));
  const fresh = [...incoming.querySelectorAll<HTMLElement>(D3_FIGURES)];
  const pairs = matchByMarkup(
    live.map((el) => builtFigureMarkup.get(el) ?? ""),
    fresh.map((el) => el.outerHTML),
  );
  for (const [liveIndex, freshIndex] of pairs) {
    const keep = live[liveIndex];
    if (keep) fresh[freshIndex]?.replaceWith(keep);
  }
};

/**
 * Replace the page's content with `next`, the `#grid-wrapper` of the rebuilt
 * page (parsed by the caller), without a reload.
 */
const swapContent = (next: Element): void => {
  const current = document.getElementById("grid-wrapper");
  if (!current) return;
  // Take ownership first, so moving live figures in is a move within one document.
  const incoming = document.adoptNode(next);
  if (!(incoming instanceof Element)) return;

  teardownMarginComments();
  carryOverFigures(current, incoming);
  window.__foresterD3?.unmountWithin(current);
  resetNotationRegistry();
  hidePopover(true);

  const { scrollX, scrollY } = window;
  // What the reader opened or closed, put back before the scroll is: the
  // offset only points at the same place if everything above it is as tall.
  const opened = snapshotOpen(current);
  current.replaceChildren(...incoming.childNodes);
  restoreOpen(current, opened);
  if (window.scrollX !== scrollX || window.scrollY !== scrollY) window.scrollTo(scrollX, scrollY);

  hydrate(current);
};

declare global {
  interface Window {
    /** Enhance a root, or swap in a rebuilt page's content; installed on load. */
    __foresterContent?: {
      readonly swapContent: (next: Element) => void;
      readonly hydrate: (root: Element) => void;
      readonly rehighlightCodeBlock: (pre: HTMLElement) => void;
    };
  }
}

window.addEventListener("load", () => {
  setupOnce();
  hydrate(document.body);
  window.__foresterContent = { swapContent, hydrate, rehighlightCodeBlock };
});

const initializeNinjaKeys = (): void => {
  const ninja = document.querySelector<NinjaKeysElement>("ninja-keys");
  if (!ninja) {
    console.warn("ninja-keys element not found; search is disabled");
    return;
  }

  fetch(getForestJsonUrl())
    .then((res) => {
      if (!res.ok) {
        throw new Error(`Failed to load forest.json (${res.status})`);
      }
      return res.json() as Promise<ForestEntry[]>;
    })
    .then((entries) => {
      const items: NinjaActionItem[] = [];

      const editIcon =
        '<svg xmlns="http://www.w3.org/2000/svg" height="20" viewBox="0 -960 960 960" width="20"><path d="M480-120v-71l216-216 71 71-216 216h-71ZM120-330v-60h300v60H120Zm690-49-71-71 29-29q8-8 21-8t21 8l29 29q8 8 8 21t-8 21l-29 29ZM120-495v-60h470v60H120Zm0-165v-60h470v60H120Z"/></svg>';
      const bookmarkIcon =
        '<svg xmlns="http://www.w3.org/2000/svg" height="20" viewBox="0 -960 960 960" width="20"><path d="M120-40v-700q0-24 18-42t42-18h480q24 0 42.5 18t18.5 42v700L420-167 120-40Zm60-91 240-103 240 103v-609H180v609Zm600 1v-730H233v-60h547q24 0 42 18t18 42v730h-60ZM180-740h480-480Z"/></svg>';

      // The root tree's own source button is the first on the page, and
      // source-links.ts has already resolved its href to whichever target
      // applies (editor on localhost, code host otherwise). Read it at
      // invocation time rather than now: both hydrations are async, and by the
      // time anyone presses the hotkey the buttons are wired.
      if (document.querySelector("a.source-button")) {
        items.push({
          id: "edit",
          title: "Open this tree's source",
          section: "Commands",
          hotkey: "cmd+e",
          icon: editIcon,
          handler: () => {
            const href = document.querySelector<HTMLAnchorElement>("a.source-button[href]")?.href;
            if (href) window.location.href = href;
          },
        });
      }

      const addItemToSection = (entry: ForestEntry, section: string, icon?: string): void => {
        items.push({
          id: entry.uri,
          title: entryLabel(entry),
          section,
          ...(icon ? { icon } : {}),
          handler: () => {
            window.location.href = entry.route;
          },
        });
      };

      const [topEntries, restEntries] = partition(entries, isTopTree);
      for (const entry of topEntries) addItemToSection(entry, "Top Trees", bookmarkIcon);
      for (const entry of restEntries) addItemToSection(entry, "All Trees");

      // Keep what other bundles put in the palette meanwhile (the dev editors' keys, src/dev/source-edit/palette.ts).
      ninja.data = [...items, ...(ninja.data ?? [])];
    })
    .catch((error) => {
      // Leaving the page cuts the request off (Firefox reports it as a network error): nothing failed.
      if (leaving) return;
      console.error("Failed to initialize ninja-keys data", error);
    });
};

/** Set once the page is being left, when requests still in flight are cut off. */
let leaving = false;
// beforeunload too: Firefox cuts the requests off as navigation starts, before pagehide.
window.addEventListener("beforeunload", () => { leaving = true; });
window.addEventListener("pagehide", () => { leaving = true; });
window.addEventListener("pageshow", () => { leaving = false; });
