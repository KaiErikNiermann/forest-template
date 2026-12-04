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

export type HotkeyAction = "focus-block" | "jump-to-block" | "move-to-gap" | "add-at-gap" | "add-below" | "add-above" | "delete-block" | "edit-heading" | "wrap-strong" | "wrap-em" | "wrap-code" | "insert-link" | "split-block" | "save-text" | "math-view" | "view-document" | "view-ast" | "view-board" | "view-graph" | "split-open" | "split-focus" | "split-close" | "toggle-recording";

/**
 * Where a key acts: on the page (offered in the command palette too, which
 * replays the key, src/dev/source-edit/palette.ts), or inside an open editor,
 * where the palette cannot open (its own key is the editor's link key there,
 * and taking focus would close the editor).
 */
export type HotkeyScope = "page" | "editing";

export interface HotkeyInfo {
  readonly action: HotkeyAction;
  readonly label: string;
  readonly fallback: string;
  readonly scope: HotkeyScope;
}

export const HOTKEYS: readonly HotkeyInfo[] = [
  { action: "focus-block", label: "Focus the block in view", fallback: "Alt+M", scope: "page" },
  { action: "jump-to-block", label: "Show block ids and jump to one", fallback: "Alt+J", scope: "page" },
  { action: "move-to-gap", label: "Show the places the block may move to, and move it to one", fallback: "Alt+G", scope: "page" },
  { action: "add-at-gap", label: "Show the places a block may be added, and add one there", fallback: "Alt+I", scope: "page" },
  { action: "add-below", label: "Add a block below", fallback: "Alt+N", scope: "page" },
  { action: "add-above", label: "Add a block above", fallback: "Alt+Shift+N", scope: "page" },
  { action: "delete-block", label: "Delete the focused block", fallback: "Delete", scope: "page" },
  { action: "edit-heading", label: "Edit the section's heading", fallback: "Alt+R", scope: "page" },
  { action: "wrap-strong", label: "Make the selected text strong", fallback: "Ctrl+B", scope: "editing" },
  { action: "wrap-em", label: "Emphasise the selected text", fallback: "Ctrl+I", scope: "editing" },
  { action: "wrap-code", label: "Make the selected text code", fallback: "Ctrl+E", scope: "editing" },
  { action: "insert-link", label: "Link the selected text to a tree", fallback: "Ctrl+K", scope: "editing" },
  { action: "split-block", label: "Split the paragraph or item at the caret", fallback: "Enter", scope: "editing" },
  { action: "save-text", label: "Save the text and stop editing", fallback: "Shift+Enter", scope: "editing" },
  { action: "math-view", label: "Switch the formula's view: visual, source, whitespace", fallback: "Alt+V", scope: "editing" },
  { action: "view-document", label: "Open this place in the document", fallback: "Alt+Shift+1", scope: "page" },
  { action: "view-ast", label: "Open this place in the AST view", fallback: "Alt+Shift+2", scope: "page" },
  { action: "view-board", label: "Open this tree on the flow board", fallback: "Alt+Shift+3", scope: "page" },
  { action: "view-graph", label: "Open this tree in the graph", fallback: "Alt+Shift+4", scope: "page" },
  { action: "split-open", label: "Open the document beside another view; in a split, change that view", fallback: "Alt+P", scope: "page" },
  { action: "split-focus", label: "Move focus to the other pane of the split", fallback: "Alt+O", scope: "page" },
  { action: "split-close", label: "Close the split's second pane", fallback: "Alt+W", scope: "page" },
  { action: "toggle-recording", label: "Start or stop recording a session for replay", fallback: "Alt+Shift+R", scope: "page" },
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

/**
 * A key press that `bindingOf` reads back as `binding`, for replaying a key
 * (the command palette's entries). A letter or digit is given its physical
 * key, as `keyName` reads it; any other key only its name.
 */
export const eventInitOf = (binding: string): KeyboardEventInit => {
  const match = /^((?:(?:Ctrl|Alt|Shift|Meta)\+)*)(.+)$/.exec(binding);
  const mods = new Set((match?.[1] ?? "").split("+"));
  const key = match?.[2] ?? binding;
  const shiftKey = mods.has("Shift");
  const letter = /^[A-Z]$/.test(key);
  const digit = /^\d$/.test(key);
  // A punctuation key's physical key depends on the layout; `keyName` reads its character instead.
  let code = key.length === 1 ? "" : key;
  if (letter) code = `Key${key}`;
  else if (digit) code = `Digit${key}`;
  return {
    key: letter && !shiftKey ? key.toLowerCase() : key,
    code,
    ctrlKey: mods.has("Ctrl"),
    altKey: mods.has("Alt"),
    shiftKey,
    metaKey: mods.has("Meta"),
  };
};

/** Whether `event` is the key bound to `action`. */
export const pressed = (event: KeyboardEvent, action: HotkeyAction, current = bindings()): boolean => bindingOf(event) === current[action];
