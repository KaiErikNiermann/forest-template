/**
 * twoslash.ts — places the type popup of a name in a Twoslash block.
 *
 * The build (src/build/stages/twoslash.ts) writes each popup inside the name it
 * belongs to, and features/twoslash.css shows it while the name is hovered. The popup
 * is `position: fixed`, so no ancestor's overflow clips it and it never widens the
 * page; what CSS cannot do is keep it inside the viewport, and that is all this does:
 * below the name, flipped above when there is no room, clamped to the window's edges.
 *
 * `is-open` mirrors `:hover` for the moment between the event and the browser's own
 * hover update, for a touch screen, where a tap is the only hover there is, and for
 * the keyboard: a name has the focus (the build gives each a tabindex), its popup
 * shows; Escape or leaving the name hides it.
 */

const TRIGGER = ".twoslash-hover";
const POPUP = ":scope > .twoslash-popup-container";
const OPEN = "is-open";
const MARGIN = 8;
const GAP = 6;

const triggerOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>(TRIGGER) : null;

/** Place `popup` below `anchor`, or above it when the room below is smaller, inside the viewport. */
export const placePopup = (anchor: DOMRect, popup: HTMLElement): void => {
  const width = popup.offsetWidth;
  const height = popup.offsetHeight;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;
  const left = Math.max(MARGIN, Math.min(anchor.left, viewportWidth - width - MARGIN));
  const below = viewportHeight - anchor.bottom;
  const top = below >= height + GAP + MARGIN || below >= anchor.top ? anchor.bottom + GAP : Math.max(MARGIN, anchor.top - height - GAP);
  popup.style.left = `${String(left)}px`;
  popup.style.top = `${String(top)}px`;
};

let open: HTMLElement | null = null;

const close = (): void => {
  open?.classList.remove(OPEN);
  open = null;
};

const show = (trigger: HTMLElement): void => {
  if (trigger === open) return;
  close();
  open = trigger;
  trigger.classList.add(OPEN);
  place(trigger);
};

const place = (trigger: HTMLElement): void => {
  const popup = trigger.querySelector<HTMLElement>(POPUP);
  if (popup !== null) placePopup(trigger.getBoundingClientRect(), popup);
};


/** Listen for hovers anywhere on the page: blocks arrive with the page and with each swapped-in page. */
export const initTwoslash = (): void => {
  document.addEventListener("pointerover", (event) => {
    const trigger = triggerOf(event.target);
    if (trigger !== null) show(trigger);
  });
  document.addEventListener("focusin", (event) => {
    const trigger = triggerOf(event.target);
    if (trigger !== null) show(trigger);
  });
  document.addEventListener("focusout", (event) => {
    const trigger = triggerOf(event.target);
    if (trigger !== null && trigger === open && !(event.relatedTarget instanceof Node && trigger.contains(event.relatedTarget))) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && open !== null) close();
  });
  document.addEventListener("pointerout", (event) => {
    const trigger = triggerOf(event.target);
    if (trigger === null || trigger !== open) return;
    const into = event.relatedTarget;
    // Moving onto the popup (a child of the name) keeps it open: its text can be selected.
    if (into instanceof Node && trigger.contains(into)) return;
    close();
  });
  const follow = (): void => {
    if (open !== null) place(open);
  };
  // A fixed popup does not move with the page, so it follows its name.
  window.addEventListener("scroll", follow, { passive: true, capture: true });
  window.addEventListener("resize", follow);
};
