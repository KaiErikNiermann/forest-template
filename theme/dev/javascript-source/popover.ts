/**
 * popover.ts — the one hover popover the theme shows, shared by `\symref`
 * (same-page symbol definitions) and by documented math symbols (`\notation`,
 * resolved through notation.json).
 *
 * It is a single element parked on <body> rather than one node per trigger:
 * a math trigger lives inside KaTeX's tightly laid-out span tree, where an
 * extra child would perturb the layout it computes. Being `position: fixed` on
 * <body> also keeps it clear of any ancestor's `overflow: auto/clip`.
 *
 * Visibility is a class (`.is-open`) toggled here, not a CSS `:hover` on an
 * ancestor — the old per-instance markup could rely on descendant selectors,
 * a body-level singleton cannot.
 */

const POPOVER_ID = "forester-popover";
/** Grace period so the pointer can travel from trigger to popover without it closing. */
const CLOSE_DELAY_MS = 120;

let popover: HTMLElement | null = null;
let closeTimer: number | null = null;

/** The shared popover element, created on first use. */
export const ensurePopover = (): HTMLElement => {
  if (popover?.isConnected) return popover;
  const el = document.createElement("div");
  el.id = POPOVER_ID;
  el.className = "symref-preview";
  el.setAttribute("role", "tooltip");
  // Keep it open while the pointer is inside, so its links are clickable.
  el.addEventListener("mouseenter", cancelClose);
  el.addEventListener("mouseleave", () => hidePopover());
  document.body.append(el);
  popover = el;
  return el;
};

/**
 * Place the popover centred below `trigger`, clamped inside the viewport, and
 * flipped above when there isn't room below. (Lifted from the original
 * per-symref positioner; it now takes the trigger rather than finding it.)
 */
export const positionPopover = (trigger: DOMRect, el: HTMLElement): void => {
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const margin = 12;
  const gap = 6;

  // Horizontal: centre on the trigger, then clamp to the viewport.
  const desiredLeft = trigger.left + trigger.width / 2 - width / 2;
  const left = Math.max(margin, Math.min(desiredLeft, vw - width - margin));

  // Vertical: prefer below; flip above when the gap below is too tight.
  const spaceBelow = vh - trigger.bottom;
  const spaceAbove = trigger.top;
  const top =
    spaceBelow >= height + gap + margin || spaceBelow >= spaceAbove
      ? trigger.bottom + gap
      : Math.max(margin, trigger.top - height - gap);

  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
};

const cancelClose = (): void => {
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer);
    closeTimer = null;
  }
};

export interface ShowOptions {
  /** Render the popover in its "unresolved" style. */
  readonly missing?: boolean;
  /** Hook to run over the injected content before it is measured (e.g. KaTeX). */
  readonly onContent?: (el: HTMLElement) => void;
}

/** Fill the popover from `html` and show it anchored to `trigger`. */
export const showPopover = (trigger: Element, html: string, opts: ShowOptions = {}): void => {
  cancelClose();
  const el = ensurePopover();
  // Trusted by construction: every caller passes either markup this page was
  // built from, or HTML the notation-registry stage rendered from a tree in
  // this forest. Nothing here originates with the reader.
  el.innerHTML = html;
  el.classList.toggle("symref-preview--missing", opts.missing === true);
  // Content must be in place *and* laid out before measuring, or the popover is
  // positioned against a stale height and lands off-centre.
  opts.onContent?.(el);
  el.classList.add("is-open");
  positionPopover(trigger.getBoundingClientRect(), el);
};

/** Hide the popover, after a short grace period unless `immediate`. */
export const hidePopover = (immediate = false): void => {
  cancelClose();
  const close = (): void => {
    popover?.classList.remove("is-open");
    closeTimer = null;
  };
  if (immediate) close();
  else closeTimer = window.setTimeout(close, CLOSE_DELAY_MS);
};

/** True when `node` is inside the popover (used to skip nested triggers). */
export const isInsidePopover = (node: Node): boolean => popover?.contains(node) ?? false;
