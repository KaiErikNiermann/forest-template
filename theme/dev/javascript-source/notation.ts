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

const HYDRATED = "notationHydrated";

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
 * off-screen anchor is placed *after* the `.katex` root, outside that subtree.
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
  if (span.dataset[HYDRATED] === "true") return;
  const addr = span.dataset["notation"]?.trim();
  if (!addr) return;
  span.dataset[HYDRATED] = "true";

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
  span.addEventListener("click", (event) => {
    if (!event.defaultPrevented) globalThis.location.assign(entry.href);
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
  katexRoot.after(anchor);
};

/**
 * Wire up every documented symbol on the page. No-ops (and issues no request)
 * when the page contains none, which is most pages.
 */
export const initNotation = async (
  baseUrl: string,
  renderMath: (el: HTMLElement) => void,
): Promise<void> => {
  // Skip triggers inside the popover itself: a symbol's own documentation tree
  // typically uses the symbol, so injected summaries contain further
  // [data-notation] spans. They still render; they just don't nest popovers.
  const spans = [...document.querySelectorAll<HTMLElement>(".katex [data-notation]")].filter(
    (s) => !isInsidePopover(s),
  );
  if (spans.length === 0) return;

  let registry: NotationRegistry;
  try {
    const response = await fetch(`${baseUrl}notation.json`);
    if (!response.ok) throw new Error(`notation.json (${response.status})`);
    registry = (await response.json()) as NotationRegistry;
  } catch (error) {
    console.warn("notation registry unavailable", error);
    return;
  }

  for (const span of spans) hydrateOne(span, registry, renderMath);
};
