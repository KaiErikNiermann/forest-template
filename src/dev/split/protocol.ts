/**
 * What the panes of a split say to the shell around them, and it to them
 * (TASK-1.31.4). A pane is a page of the forest in an iframe of the shell
 * (/__dev/split/), so both sides are same-origin and talk by `postMessage`:
 * a message names a place as the other views do (src/dev/view-switch.ts),
 * a tree and the bytes of its file, so neither side needs the other's DOM.
 *
 *  - `select`: the pane's selection moved to this place (pane to shell).
 *  - `show`: select this place (shell to pane). A pane never answers a
 *    `show` with a `select`, so the two cannot echo.
 *  - `ready`: the board or graph page has loaded and listens (pane to shell),
 *    so the shell can show it the place it holds; a page reloaded by a
 *    rebuild starts from its own address, which may be an older place.
 *
 * The shell is the hub: it relays a `select` from one pane as a `show` to the
 * other. A pane learns that it is one from the name of its window.
 */
import { parseRange, type ByteRange, type Place } from "../view-switch";

const CHANNEL = "forester-split";

export type PaneMessage =
  | { readonly kind: "select"; readonly place: Place }
  | { readonly kind: "show"; readonly place: Place }
  | { readonly kind: "ready" };

const isPlace = (value: unknown): value is Place => {
  if (typeof value !== "object" || value === null) return false;
  const { tree, at } = value as { tree?: unknown; at?: unknown };
  if (typeof tree !== "string") return false;
  if (at === null) return true;
  const range = at as Partial<ByteRange> | undefined;
  return typeof range?.start === "number" && typeof range.end === "number" && parseRange(`${range.start}-${range.end}`) !== null;
};

/** `data` as a pane message, or null for any other message. */
export const paneMessageOf = (data: unknown): PaneMessage | null => {
  if (typeof data !== "object" || data === null) return null;
  const { channel, kind, place } = data as { channel?: unknown; kind?: unknown; place?: unknown };
  if (channel !== CHANNEL) return null;
  if (kind === "ready") return { kind };
  return (kind === "select" || kind === "show") && isPlace(place) ? { kind, place } : null;
};

export const sendPaneMessage = (target: Window, message: PaneMessage): void => {
  if (message.kind === "ready") { target.postMessage({ channel: CHANNEL, kind: "ready" }, window.location.origin); return; }
  const { kind, place } = message;
  // Plain data: a place held in reactive state is a proxy, which postMessage cannot clone.
  const at = place.at === null ? null : { start: place.at.start, end: place.at.end };
  target.postMessage({ channel: CHANNEL, kind, place: { tree: place.tree, at } }, window.location.origin);
};

export type PaneRole = "document" | "second";

/**
 * The name of the pane's iframe. A window's name outlives the pages loaded in
 * it, so a link followed inside the document pane still leaves a pane, which
 * an address parameter would not.
 */
export const paneName = (role: PaneRole): string => `forester-split-${role}`;

/** Which pane this window is, from its name; null for a window that is none. */
export const paneRoleOf = (name: string): PaneRole | null => (["document", "second"] as const).find((role) => name === paneName(role)) ?? null;
