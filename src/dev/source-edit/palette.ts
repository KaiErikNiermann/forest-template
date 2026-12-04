/*
 * The page editors' keys in the command palette (the site's <ninja-keys>,
 * theme/dev/javascript-source/forester.ts): one entry per key that acts on the
 * page (src/dev/hotkeys.ts, scope "page"), which does what the key does by
 * replaying it, as currently bound, where the focus was when the palette
 * opened (closing the palette, by an entry or by Escape, gives it back).
 * Replaying the key rather than calling each editor keeps one code path per
 * action, and a rebinding in the Dev options panel carries over.
 *
 * The keys that act inside an open editor (scope "editing") are not offered:
 * the palette cannot open there, since its key is the editor's link key and
 * taking the focus would close the editor.
 */
import type { INinjaAction, NinjaKeys } from "@appulsauce/ninja-keys";
import { bindings, eventInitOf, HOTKEYS, HOTKEYS_CHANGED, type HotkeyAction } from "../hotkeys";
import { lucide } from "../icons";

const ID_PREFIX = "editor-key:";
const SECTION = "Editor";
// Lucide "keyboard", at the size of the palette's other icons (forester.ts).
const KEYBOARD_ICON = lucide('<path d="M10 8h.01"/><path d="M12 12h.01"/><path d="M14 8h.01"/><path d="M16 12h.01"/><path d="M18 8h.01"/><path d="M6 8h.01"/><path d="M7 16h10"/><path d="M8 12h.01"/><rect width="20" height="16" x="2" y="4" rx="2"/>', 20);

/** Where the focus was when the palette opened: the replayed key goes there. */
let origin: Element | null = null;

/** Whether `action` does anything from where the palette was opened; the others are left out of the list. */
const offered = (action: HotkeyAction): boolean => {
  switch (action) {
    // Deleting acts on the focused block handle only.
    case "delete-block": { return origin?.matches(".dev-block-handle") === true; }
    // Only a page inside a split has another pane to move to or close.
    case "split-focus":
    case "split-close": { return window.parent !== window; }
    default: { return true; }
  }
};

/** Give the focus back to where it was when the palette opened, or to the page. */
const giveBackFocus = (ninja: HTMLElement): void => {
  if (document.activeElement !== ninja) return;
  if (origin instanceof HTMLElement && origin.isConnected && origin !== document.body) origin.focus({ preventScroll: true });
  // Left in the palette's search field, every page key after would count as typed in a field.
  else ninja.blur();
};

/**
 * Press `action`'s key where the focus is, once the palette has closed and
 * given the focus back. Down and up, as a real press: the palette's hotkey
 * library counts a modifier held from its keydown until its keyup, and without
 * one would read every key after as still holding it.
 */
const replay = (action: HotkeyAction): void => {
  window.setTimeout(() => {
    const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    const init = { ...eventInitOf(bindings()[action]), bubbles: true, cancelable: true, composed: true };
    target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
  }, 0);
};

const entries = (): INinjaAction[] => {
  const current = bindings();
  return HOTKEYS.filter((h) => h.scope === "page" && offered(h.action)).map((h) => ({
    id: `${ID_PREFIX}${h.action}`,
    title: `${h.label} (${current[h.action]})`,
    section: SECTION,
    // Not `hotkey`: the palette would bind it too, and the key would act twice.
    keywords: `editor key ${current[h.action]}`,
    icon: KEYBOARD_ICON,
    handler: () => { replay(h.action); },
  }));
};

/** Put this module's entries in the palette, after whatever it already holds. */
const refresh = (ninja: NinjaKeys): void => {
  ninja.data = [...ninja.data.filter((a) => !a.id.startsWith(ID_PREFIX)), ...entries()];
};

export const initPalette = async (): Promise<void> => {
  const ninja = document.querySelector<NinjaKeys>("ninja-keys");
  if (ninja === null) return;
  // The element is defined by the site's bundle, which may run after this one.
  await customElements.whenDefined("ninja-keys");
  ninja.addEventListener("open", () => {
    origin = document.activeElement;
    refresh(ninja);
  });
  ninja.addEventListener("close", () => { giveBackFocus(ninja); });
  window.addEventListener(HOTKEYS_CHANGED, () => { refresh(ninja); });
  refresh(ninja);
};
