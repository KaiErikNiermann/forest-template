/**
 * notation.ts — hover documentation for math symbols.
 *
 * `\notation{addr}{body}` in base-macros wraps a symbol's TeX in KaTeX's
 * `\htmlData`, so after KaTeX runs the symbol is a span carrying
 * `data-notation="<tree address>"`. This module pairs those spans with the
 * `notation-registry` build stage's output and opens the shared popover.
 *
 * Must run *after* KaTeX: the spans do not exist until it has rendered.
 */

import { hidePopover, isInsidePopover, showPopover } from "./popover";

interface NotationEntry {
  readonly addr: string;
  readonly href: string;
  readonly title: string;
  readonly titleText: string;
  readonly taxon: string | null;
  readonly summary: string;
}

interface NotationRegistry {
  readonly version: number;
  readonly entries: Readonly<Record<string, NotationEntry>>;
}

/** Spans already wired, so hydrating a root twice adds no second listener or anchor. */
const hydrated = new WeakSet<HTMLElement>();

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c] ?? c);

const popoverHtml = (entry: NotationEntry): string => {
  const taxon = entry.taxon ? `<span class="notation-taxon">${escapeHtml(entry.taxon)}</span> ` : "";
  return [
    `<a class="notation-title" href="${escapeHtml(entry.href)}">${taxon}${entry.title}</a>`,
    entry.summary,
    `<a class="notation-more" href="${escapeHtml(entry.href)}">Read the full note →</a>`,
  ].join("");
};

/**
 * A focusable, screen-reader-visible link for each documented symbol.
 *
 * KaTeX marks its visual output `aria-hidden="true"` and drops `\htmlData`
 * attributes from the MathML branch entirely, so the hover trigger is
 * unreachable by assistive tech and cannot be made reachable in place —
 * `tabindex` inside an `aria-hidden` subtree is an anti-pattern. Instead an
 * off-screen anchor is placed at the end of the `.katex` root, after (outside)
 * the aria-hidden `.katex-html` subtree.
 */
const a11yAnchor = (entry: NotationEntry): HTMLAnchorElement => {
  const a = document.createElement("a");
  a.className = "notation-a11y";
  a.href = entry.href;
  a.textContent = `Notation: ${entry.titleText}`;
  return a;
};

const hydrateOne = (
  span: HTMLElement,
  registry: NotationRegistry,
  renderMath: (el: HTMLElement) => void,
): void => {
  if (hydrated.has(span)) return;
  const addr = span.dataset["notation"]?.trim();
  if (!addr) return;
  hydrated.add(span);

  const entry = registry.entries[addr];
  // The affordance is only added once we know there is something to show, so a
  // missing registry never advertises a hover that cannot happen.
  span.classList.add(entry ? "notation" : "notation-missing");

  const html = entry ? popoverHtml(entry) : `unresolved: ${escapeHtml(addr)}`;
  const open = (): void => {
    showPopover(span, html, {
      ...(entry ? {} : { missing: true }),
      onContent: renderMath,
    });
  };

  span.addEventListener("mouseenter", open);
  span.addEventListener("mouseleave", () => hidePopover());

  if (!entry) return;
  // A click goes to the symbol's note. A tap has no hover before it, so it only
  // opens the popover, whose links lead on; navigating at once would leave the
  // page before the popover could be read.
  let touched = false;
  span.addEventListener("pointerdown", (event) => {
    touched = event.pointerType === "touch";
  });
  span.addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    if (touched) {
      event.preventDefault();
      open();
      return;
    }
    globalThis.location.assign(entry.href);
  });

  const katexRoot = span.closest(".katex");
  if (!katexRoot) return;
  const anchor = a11yAnchor(entry);
  // The anchor stays off-screen, so mark the symbol it stands for instead —
  // otherwise keyboard focus would have no visible indicator at all.
  anchor.addEventListener("focus", () => {
    span.classList.add("is-active");
    open();
  });
  anchor.addEventListener("blur", () => {
    span.classList.remove("is-active");
    hidePopover();
  });
  // Inside the root, after the aria-hidden `.katex-html`: `.katex` is the
  // anchor's containing block (math.css), so a formula that overflows its column
  // takes the anchor with it into the scroll box instead of leaving it at a
  // static position that widens the page.
  katexRoot.append(anchor);
};

let registryLoad: Promise<NotationRegistry> | null = null;

const fetchRegistry = async (baseUrl: string): Promise<NotationRegistry> => {
  const response = await fetch(`${baseUrl}notation.json`);
  if (!response.ok) throw new Error(`notation.json (${response.status})`);
  return (await response.json()) as NotationRegistry;
};

/** One request serves every root hydrated until `resetNotationRegistry`; a failed one is retried. */
const loadRegistry = (baseUrl: string): Promise<NotationRegistry> => {
  registryLoad ??= fetchRegistry(baseUrl).catch((error: unknown) => {
    registryLoad = null;
    throw error;
  });
  return registryLoad;
};

/** Forget the fetched registry: a rebuild can change what a symbol's note says. */
export const resetNotationRegistry = (): void => {
  registryLoad = null;
};

/**
 * Wire up every documented symbol under `root`. No-ops (and issues no request)
 * when it contains none, which is most pages.
 */
export const initNotation = async (
  baseUrl: string,
  renderMath: (el: HTMLElement) => void,
  root: Element = document.body,
): Promise<void> => {
  // Skip triggers inside the popover itself: a symbol's own documentation tree
  // typically uses the symbol, so injected summaries contain further
  // [data-notation] spans. They still render; they just don't nest popovers.
  const spans = [...root.querySelectorAll<HTMLElement>(".katex [data-notation]")].filter(
    (s) => !isInsidePopover(s),
  );
  if (spans.length === 0) return;

  let registry: NotationRegistry;
  try {
    registry = await loadRegistry(baseUrl);
  } catch (error) {
    console.warn("notation registry unavailable", error);
    return;
  }

  for (const span of spans) hydrateOne(span, registry, renderMath);
};
