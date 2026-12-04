/*
 * The dev tools' toast: one short message at the bottom centre of the page,
 * with at most one action (Undo, Copy). Shared by the bundles that report
 * something done or failed (the block editors' deletes, source-edit/insert.ts;
 * the session recorder, page-debug.ts). Each bundle has its own copy of this
 * module, so the element is found by its id and made once per page: two
 * messages never stack, the later one replaces the earlier.
 */

const ID = "dev-toast";
/** The space kept between the toast and the build indicator's column when it is lifted above it. */
const CLEARANCE = 8;

const CSS = String.raw`
.dev-toast {
  position: fixed; z-index: 1000; inset-block-end: 16px; inset-inline-start: 50%; translate: -50% 0;
  /* Its own width, not the half of the viewport left of 50% gives it: the message stays on one line on a phone. */
  inline-size: max-content; max-inline-size: calc(100vw - 32px);
  display: flex; align-items: center; gap: 12px; padding: 6px 6px 6px 12px;
  font: 0.8125rem/1.25 system-ui, sans-serif; color: var(--bg-color, #fff);
  background: color-mix(in srgb, var(--text-color, #1b1b21) 88%, transparent); border-radius: var(--radius-md, 6px);
}
.dev-toast[hidden] { display: none; }
.dev-toast[data-tone="error"] { color: #fff; background: color-mix(in srgb, var(--error-color, #c0392b) 92%, #000); }
.dev-toast-action {
  min-block-size: 28px; padding-inline: 10px; font: inherit; font-weight: 600; color: inherit;
  background: color-mix(in srgb, var(--bg-color, #fff) 16%, transparent); border: 0; border-radius: 4px; cursor: pointer;
}
`;

/** Lift `el`, a box fixed to the bottom of the viewport, above the build indicator when they would meet (TASK-42.1: on a phone they did). */
const clearOfBuildIndicator = (el: HTMLElement): void => {
  el.style.removeProperty("inset-block-end");
  const indicator = document.querySelector("#build-indicator");
  if (el.hidden || indicator === null) return;
  const [a, b] = [el.getBoundingClientRect(), indicator.getBoundingClientRect()];
  const meet = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  if (meet) el.style.insetBlockEnd = `${String(window.innerHeight - b.top + CLEARANCE)}px`;
};

/**
 * The page's toast, made (with its style, and kept clear of the build
 * indicator) the first time any bundle asks. A bundle that shows messages from
 * the start calls it at its own start, so the (hidden) toast is in the page
 * from then on, as it always was for the block editors.
 */
export const initToast = (): HTMLElement => {
  const found = document.getElementById(ID);
  if (found !== null) return found;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const toast = document.createElement("div");
  toast.id = ID;
  toast.className = "dev-toast";
  toast.hidden = true;
  document.body.append(toast);
  const place = (): void => { clearOfBuildIndicator(toast); };
  // The indicator's column grows and shrinks (the badge, the stage list) and the window changes: place the toast again.
  window.addEventListener("resize", place);
  const watchIndicator = (): void => {
    const indicator = document.querySelector("#build-indicator");
    if (indicator !== null) new ResizeObserver(place).observe(indicator);
  };
  if (document.querySelector("#build-indicator") === null) window.addEventListener("load", watchIndicator, { once: true });
  else watchIndicator();
  return toast;
};

export interface ToastAction {
  readonly label: string;
  readonly run: () => void;
}

export interface ToastOptions {
  readonly action?: ToastAction;
  /** "error": drawn as a failure and announced at once (role alert) rather than politely. */
  readonly tone?: "error";
  /** Hide it after this many ms, unless another message has replaced it by then. */
  readonly hideAfter?: number;
}

/** Show `message`; returns a ticket that `hideToast` takes, so a late hide leaves a newer message alone. */
export const showToast = (message: string, options: ToastOptions = {}): string => {
  const toast = initToast();
  const text = document.createElement("span");
  text.textContent = message;
  toast.replaceChildren(text);
  if (options.action !== undefined) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dev-toast-action";
    button.textContent = options.action.label;
    button.addEventListener("click", options.action.run);
    toast.append(button);
  }
  toast.setAttribute("role", options.tone === "error" ? "alert" : "status");
  if (options.tone === undefined) delete toast.dataset["tone"];
  else toast.dataset["tone"] = options.tone;
  // Counted on the element, which every bundle shares: a counter of this module's own would repeat another's.
  const ticket = String(Number(toast.dataset["ticket"] ?? "0") + 1);
  toast.dataset["ticket"] = ticket;
  toast.hidden = false;
  clearOfBuildIndicator(toast);
  if (options.hideAfter !== undefined) window.setTimeout(() => { hideToast(ticket); }, options.hideAfter);
  return ticket;
};

/** Hide the toast if it still shows the message `ticket` names (any message, without one). */
export const hideToast = (ticket?: string): void => {
  const toast = document.getElementById(ID);
  if (toast === null || (ticket !== undefined && toast.dataset["ticket"] !== ticket)) return;
  toast.hidden = true;
};
