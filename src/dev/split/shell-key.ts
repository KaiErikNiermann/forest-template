/**
 * What the view and split keys do in a page that holds a split (the AST view
 * and the split view, TASK-1.31.4): a view key leaves for that view whole on
 * the place the shell is at, and the open key steps the second pane on to the
 * next view. The focus and close keys belong to the split itself (Split.svelte).
 */
import { splitKeyOf } from "./keys";
import { nextSecondView, rememberSecondView, splitUrl, viewKeyOf, viewUrl, type Place, type SecondView } from "../view-switch";

/** Act on `event` if it is one of those keys; `place` is null while the shell has none (no tree named yet). */
export const onShellKey = (event: KeyboardEvent, place: Place | null, second: SecondView, site: string): void => {
  const kind = viewKeyOf(event);
  const split = splitKeyOf(event);
  if ((kind === null && split !== "open") || (event.target instanceof HTMLElement && event.target.closest("input, textarea, select") !== null)) return;
  event.preventDefault();
  if (place === null) return;
  if (split === "open") {
    const next = nextSecondView(second);
    rememberSecondView(next);
    location.assign(splitUrl(next, place, site));
  } else if (kind !== null && !(kind === "ast" && second === "ast")) location.assign(viewUrl(kind, place, site));
};
