/*
 * Blocks that a move displaces slide to their new place instead of jumping
 * (the FLIP technique: measure First, change the DOM, measure Last, animate
 * the Inverse away). Only what moved relative to its parent animates, so a
 * list that shifts takes its items with it rather than moving them twice.
 *
 * Overlays drawn from a block's box (the band, the lift bar) are followers:
 * at a move each is placed where the block ends up and slides there in the
 * same animation, so it moves with the block frame for frame instead of
 * jumping after it.
 */

const FLIP_MS = 160;
const ID = "dev-flip";

/** The elements a change inside `containers` can shift: their children, and each ancestor's children up to the article. */
export const shiftable = (...containers: (Element | null)[]): Set<HTMLElement> => {
  const out = new Set<HTMLElement>();
  for (let el of containers) {
    for (; el !== null && el !== document.body; el = el.parentElement) {
      for (const child of el.children) if (child instanceof HTMLElement) out.add(child);
      if (el.tagName === "ARTICLE") break;
    }
  }
  return out;
};

/** Overlays to place again at every move, with how to place them (from the layout, not a frame of a slide). */
const followers = new Map<HTMLElement, () => void>();

/** Make `el` follow the blocks it is drawn against; the returned function stops it. */
export const follow = (el: HTMLElement, place: () => void): (() => void) => {
  followers.set(el, place);
  return () => { followers.delete(el); };
};

/** Run `change`, then slide each of `els`, and every follower, from where it was to where it is now. */
export const withFlip = (els: Iterable<HTMLElement>, change: () => void): void => {
  const list = [...els, ...followers.keys()];
  // From where they are seen now, mid-slide included.
  const first = new Map(list.map((el) => [el, el.getBoundingClientRect()]));
  change();
  for (const el of list) for (const a of el.getAnimations()) if (a.id === ID) a.cancel();
  // With the slides gone, the layout is the final one: place the followers in it.
  for (const place of followers.values()) place();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const shift = new Map<HTMLElement, { dx: number; dy: number }>();
  for (const [el, was] of first) {
    const now = el.getBoundingClientRect();
    shift.set(el, { dx: was.left - now.left, dy: was.top - now.top });
  }
  for (const [el, { dx, dy }] of shift) {
    const parent = el.parentElement === null ? undefined : shift.get(el.parentElement);
    const x = dx - (parent?.dx ?? 0);
    const y = dy - (parent?.dy ?? 0);
    if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) continue;
    const animation = el.animate([{ translate: `${x}px ${y}px` }, { translate: "0 0" }], { duration: FLIP_MS, easing: "ease-out" });
    animation.id = ID;
  }
};

/** Finish every slide at once, so what is measured next is the layout, not a frame of the slide. */
export const settleFlips = (): void => {
  for (const a of document.getAnimations()) if (a.id === ID) a.finish();
};

/** Once every running slide has ended (or been cancelled): what is measured then is where things are. */
export const flipsDone = async (): Promise<void> => {
  await Promise.allSettled(document.getAnimations().filter((a) => a.id === ID).map(async (a) => await a.finished));
};
