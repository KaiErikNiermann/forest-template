/*
 * The page editors' keyboard shortcuts, in one place (TASK-1.16.3): their
 * defaults, the user's own choices (localStorage, set in the Dev options
 * panel, theme-ui.ts) and the test a key press is checked with. Shared by the
 * editors' bundle and the panel's; a change in the panel is announced with
 * HOTKEYS_CHANGED so an open page picks it up without a reload.
 *
 * A binding is written as modifiers and a key, `Alt+Shift+N`: modifiers in
 * the order Ctrl, Alt, Shift, Meta, then the key as KeyboardEvent.key reports
 * it (a letter upper-cased). Letters are matched by `code` as well, since
 * Alt+letter types another character on some layouts (macOS: Alt+N is ˜).
 */

export type HotkeyAction = "focus-block" | "add-below" | "add-above" | "delete-block" | "edit-heading";

export interface HotkeyInfo {
  readonly action: HotkeyAction;
  readonly label: string;
  readonly fallback: string;
}

export const HOTKEYS: readonly HotkeyInfo[] = [
  { action: "focus-block", label: "Focus the block in view", fallback: "Alt+M" },
  { action: "add-below", label: "Add a block below", fallback: "Alt+N" },
  { action: "add-above", label: "Add a block above", fallback: "Alt+Shift+N" },
  { action: "delete-block", label: "Delete the focused block", fallback: "Delete" },
  { action: "edit-heading", label: "Edit the section's heading", fallback: "Alt+R" },
];

export const HOTKEYS_CHANGED = "dev-hotkeys-changed";
const STORAGE_KEY = "forester-dev-hotkeys";

const isAction = (value: string): value is HotkeyAction => HOTKEYS.some((h) => h.action === value);

/** The user's bindings over the defaults. */
export const bindings = (): Readonly<Record<HotkeyAction, string>> => {
  const out = Object.fromEntries(HOTKEYS.map((h) => [h.action, h.fallback])) as Record<HotkeyAction, string>;
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    for (const [action, binding] of Object.entries(saved)) if (isAction(action) && typeof binding === "string" && binding !== "") out[action] = binding;
  } catch { /* storage unavailable or not JSON: the defaults */ }
  return out;
};

/** Set `action`'s binding; null puts back the default. */
export const setBinding = (action: HotkeyAction, binding: string | null): void => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    if (binding === null) delete saved[action];
    else saved[action] = binding;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch { /* storage unavailable: nothing kept */ }
  window.dispatchEvent(new Event(HOTKEYS_CHANGED));
};

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta", "AltGraph", "CapsLock"]);

/** The key itself, as a binding names it: a letter or digit by its physical key, upper-cased. */
const keyName = (event: KeyboardEvent): string => {
  const physical = /^(?:Key([A-Z])|Digit(\d))$/.exec(event.code);
  if (physical !== null) return physical[1] ?? physical[2]!;
  return event.key.length === 1 ? event.key.toUpperCase() : event.key;
};

/** The binding a key press writes, or null for a lone modifier. */
export const bindingOf = (event: KeyboardEvent): string | null => {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const mods = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Meta"].filter((m): m is string => m !== false);
  return [...mods, keyName(event)].join("+");
};

/** Whether `event` is the key bound to `action`. */
export const pressed = (event: KeyboardEvent, action: HotkeyAction, current = bindings()): boolean => bindingOf(event) === current[action];
