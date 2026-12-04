import { test } from "node:test";
import assert from "node:assert/strict";
import { bindingOf, eventInitOf, HOTKEYS } from "../dev/hotkeys";

/** What a browser fills in for fields a KeyboardEventInit leaves out. */
const press = (binding: string): KeyboardEvent => {
  const init = eventInitOf(binding);
  return { key: "", code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init } as KeyboardEvent;
};

test("a replayed key reads back as the binding it was made from", () => {
  const bindings = [...HOTKEYS.map((h) => h.fallback), "Ctrl+Alt+Shift+Meta+Z", "Alt+/", "Ctrl++", "F5", "Shift+Tab", "Alt+0"];
  for (const binding of bindings) assert.equal(bindingOf(press(binding)), binding);
});

test("a letter without Shift is the lower-case character, as a real press types it", () => {
  assert.deepEqual([eventInitOf("Alt+N").key, eventInitOf("Alt+Shift+N").key], ["n", "N"]);
  assert.equal(eventInitOf("Alt+Shift+1").code, "Digit1");
});
