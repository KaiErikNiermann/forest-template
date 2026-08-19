/**
 * toc-popout.ts — the table of contents as a side drawer.
 *
 * The forest's TOC lives in `nav#toc`, which the desktop grid parks to the right
 * of the prose and the narrow layout stacks underneath it. Either way it leaves
 * the viewport as soon as you start reading: scrolled past on a wide screen,
 * below the fold on a narrow one. This gives it a second, on-demand home without
 * touching the original — the `nav#toc` at the bottom stays exactly where it is.
 *
 * The reveal is need-driven rather than always-on. An IntersectionObserver
 * watches the real TOC and the `#toc-toggle` button appears only while it isn't
 * on screen — which covers BOTH cases with one mechanism, since "squeezed to the
 * bottom" and "scrolled past" are both just "not intersecting the viewport". A
 * page with no TOC never constructs any of this, so the button stays hidden.
 *
 * The drawer holds a *clone* of the list. The TOC is static server-rendered
 * markup, so a clone can't drift; cloning (rather than moving the node) is what
 * keeps the bottom TOC intact and keeps the observer's target alive.
 */

const DRAWER_ID = "toc-drawer";
const BACKDROP_ID = "toc-backdrop";

/** Strip ids from a cloned subtree — two copies of the TOC must not duplicate ids. */
const stripIds = (root: Element): void => {
  root.removeAttribute("id");
  for (const el of root.querySelectorAll("[id]")) el.removeAttribute("id");
};

export const initTocPopout = (): void => {
  const toc = document.querySelector<HTMLElement>("nav#toc");
  const toggle = document.getElementById("toc-toggle");
  if (!toc || !toggle) return;

  // The list is the payload; the TOC's own <h1> is dropped because the drawer
  // carries its own heading.
  const list = toc.querySelector("ul");
  if (!list) return;

  // ---- drawer -------------------------------------------------------------
  const backdrop = document.createElement("div");
  backdrop.id = BACKDROP_ID;
  backdrop.className = "toc-backdrop";

  const drawer = document.createElement("aside");
  drawer.id = DRAWER_ID;
  drawer.className = "toc-drawer";
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-label", "Table of contents");

  const head = document.createElement("div");
  head.className = "toc-drawer__head";
  const title = document.createElement("h2");
  title.className = "toc-drawer__title";
  title.textContent = "Table of Contents";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "toc-drawer__close";
  close.setAttribute("aria-label", "Close table of contents");
  close.title = "Close table of contents";
  close.innerHTML =
    '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  head.append(title, close);

  const body = document.createElement("div");
  body.className = "toc-drawer__body";
  const clone = list.cloneNode(true);
  if (clone instanceof Element) { stripIds(clone); body.append(clone); }

  drawer.append(head, body);
  document.body.append(backdrop, drawer);

  // ---- open/close ---------------------------------------------------------
  let open = false;
  let tocOnScreen = true;

  /** The button is shown only while the real TOC is off-screen. */
  const syncToggle = (): void => {
    if (open) return; // never pull the control out from under an open drawer
    if (tocOnScreen) toggle.setAttribute("hidden", "");
    else toggle.removeAttribute("hidden");
  };

  const setOpen = (next: boolean): void => {
    open = next;
    drawer.dataset.open = next ? "true" : "false";
    backdrop.dataset.open = next ? "true" : "false";
    toggle.setAttribute("aria-expanded", next ? "true" : "false");
    const label = next ? "Hide table of contents" : "Show table of contents";
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("title", label);
    // While open the button must stay reachable even if the TOC scrolls back
    // into view — otherwise the control that opened the drawer vanishes under it.
    if (next) toggle.removeAttribute("hidden");
    else syncToggle();
    // Deferred a frame: the drawer is `visibility: hidden` while shut, and
    // focus() is a no-op on an element that is still computed-hidden — the
    // attribute flip above hasn't been styled yet at this point.
    requestAnimationFrame(() => {
      if (next) close.focus();
      else if (!toggle.hasAttribute("hidden")) toggle.focus();
    });
  };

  toggle.addEventListener("click", () => { setOpen(!open); });
  close.addEventListener("click", () => { setOpen(false); });
  backdrop.addEventListener("click", () => { setOpen(false); });
  // A TOC entry is a link to another page; close first so returning via the back
  // button doesn't land on a page with the drawer still hanging open.
  body.addEventListener("click", (e: MouseEvent) => {
    if (e.target instanceof Element && e.target.closest("a")) setOpen(false);
  });
  document.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) setOpen(false);
  });

  // ---- visibility of the button -------------------------------------------
  //
  // One observer answers both "scrolled past it" and "squeezed below the fold".
  //
  // The observed node is the TOC's inner content block, NOT `nav#toc` itself:
  // the nav is a grid item and stretches to the full row height (i.e. the whole
  // article — 14000px on a long page), so it intersects the viewport almost
  // everywhere and the button would never appear. The block inside it has the
  // TOC's real height.
  const target = toc.querySelector("div.block") ?? list;

  const observer = new IntersectionObserver(
    (entries) => {
      const last = entries.at(-1);
      if (!last) return;
      tocOnScreen = last.isIntersecting;
      syncToggle();
    },
    { threshold: 0 },
  );
  observer.observe(target);
};
