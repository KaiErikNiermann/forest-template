/*
 * A rebuild shown without a reload (TASK-23).
 *
 * After a build the dev server sends {type: "reload", ran: [stages]}. When no
 * stage that changes what a page loads ran (PAGE_ASSET_STAGES), this fetches
 * the rebuilt page and hands its #grid-wrapper to the theme (window.__foresterContent.swapContent), which
 * swaps the article and its table of contents in one frame and hydrates them;
 * scroll, focus outside the article and open panels stay. The dev editors
 * then drop what referred to the old content (CONTENT_SWAPPED). Anything else
 * (the theme's own JS or CSS rebuilt, a page that no longer exists, a theme
 * without the swap) is a full reload, as before.
 *
 * Served bundled at /__dev/live-update.js by the dev server, for a trusted
 * peer only. Typechecked via src/dev/tsconfig.json.
 */

import { PAGE_ASSET_STAGES } from "../build/build-run";
import { CONTENT_SWAPPED } from "./events";

interface ForesterContent {
  readonly swapContent: (next: Element) => void;
}

declare global {
  interface Window {
    __foresterContent?: ForesterContent;
    __liveUpdate?: (ran: readonly string[] | undefined) => Promise<boolean>;
  }
}

/** The stylesheets and scripts a page loads: a rebuilt page that loads others needs a real load. */
const assetsOf = (doc: Document): string[] =>
  [...doc.querySelectorAll<HTMLLinkElement | HTMLScriptElement>("head link[rel=stylesheet], head script[src]")]
    .map((el) => el.getAttribute("href") ?? el.getAttribute("src") ?? "");

/**
 * The stylesheets and scripts the rebuilt page loads that this one does not: a
 * swap would leave them out, so only a reload shows that page. Ones this page
 * has beyond the served page's (added by a script at run time) do not count.
 */
const newAssets = (next: Document): string[] => {
  const have = new Set(assetsOf(document));
  return assetsOf(next).filter((a) => !have.has(a));
};

/**
 * The latest update asked for. Two reloads close together run two updates,
 * and their fetches can answer out of order: an update whose fetch answers
 * after a newer update began drops its page, so an older build never lands
 * over a newer one (e2e/specs/stress.spec.ts).
 */
let generation = 0;

/** The dev modules' gates, as the server's reload asks them (server.ts getStyleUi). */
const pageBusy = (): boolean =>
  [window.__sourceEdit, (window as Window & { __styleUi?: { busy: () => boolean } }).__styleUi]
    .some((gate) => typeof gate?.busy === "function" && gate.busy());
// The server's hold, mirrored: poll, and give up waiting after a minute (server.ts RELOAD_POLL, RELOAD_MAX_WAIT).
const HOLD_POLL_MS = 400;
const HOLD_MAX_MS = 60_000;

/** Swap the rebuilt page's content in place; false when only a reload will do. */
const liveUpdate = async (ran: readonly string[] | undefined): Promise<boolean> => {
  const content = window.__foresterContent;
  // Why a swap gave way to a reload, for the console: a reload is otherwise indistinguishable from one.
  const reload = (why: string): false => { console.debug(`[dev] reloading, not swapping: ${why}`); return false; };
  if (content === undefined) return reload("the page has no swappable content");
  if (ran === undefined) return reload("the server did not say which stages ran");
  const asset = ran.find((stage) => PAGE_ASSET_STAGES.has(stage));
  if (asset !== undefined) return reload(`${asset} changed what the page loads`);
  generation += 1;
  const mine = generation;
  const response = await fetch(location.pathname + location.search, { cache: "no-store" });
  const html = response.ok ? await response.text() : null;
  // Superseded while fetching: the newer update shows the newer page.
  if (mine !== generation) return true;
  if (html === null) return reload(`the page answered ${response.status}`);
  // Something began while fetching (an editor opening, a drag): the reload waited for the page
  // to be idle before it asked, so this waits again before swapping, as long as no newer update begins.
  for (let waited = 0; pageBusy() && waited < HOLD_MAX_MS; waited += HOLD_POLL_MS) {
    await new Promise((resolve) => { setTimeout(resolve, HOLD_POLL_MS); });
    if (mine !== generation) return true;
  }
  const next = new DOMParser().parseFromString(html, "text/html");
  const grid = next.querySelector("#grid-wrapper");
  if (grid === null || document.querySelector("#grid-wrapper") === null) return reload("a page without the content grid");
  const added = newAssets(next);
  if (added.length > 0) return reload(`it loads ${added.join(", ")}`);
  if (next.title !== document.title) document.title = next.title;
  const { scrollX, scrollY } = window;
  content.swapContent(grid);
  if (window.scrollX !== scrollX || window.scrollY !== scrollY) window.scrollTo(scrollX, scrollY);
  window.dispatchEvent(new Event(CONTENT_SWAPPED));
  return true;
};

window.__liveUpdate = async (ran) => {
  try {
    return await liveUpdate(ran);
  } catch (error) {
    console.warn("live update failed, reloading", error);
    return false;
  }
};
