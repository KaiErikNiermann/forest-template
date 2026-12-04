/**
 * The split view's keys (TASK-1.31.4; defaults in ../hotkeys.ts): open it or
 * change what the second pane shows, move focus to the other pane, close the
 * second pane. One test shared by the shells that hold a split, by the pages
 * that hand a key to the shell around them, and by the page that opens one.
 */
import { bindings, pressed, type HotkeyAction } from "../hotkeys";

export type SplitKey = "open" | "focus" | "close";

const KEYS: readonly (readonly [HotkeyAction, SplitKey])[] = [
  ["split-open", "open"],
  ["split-focus", "focus"],
  ["split-close", "close"],
];

/** The split key `event` is, if any. */
export const splitKeyOf = (event: KeyboardEvent): SplitKey | null => {
  const current = bindings();
  return KEYS.find(([action]) => pressed(event, action, current))?.[1] ?? null;
};
