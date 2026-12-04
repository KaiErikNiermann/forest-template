// Which recorded events the replayer plays itself and which it leaves to the browser. Replaying
// must never double an effect: a key press played through the keyboard produces its own text
// input, so the recorded `beforeinput` behind it is not played again, while text that arrived
// with no key press (an on-screen keyboard, an IME commit) is inserted as text.
const APPLY = { kind: "apply" };
const skip = (reason) => ({ kind: "skip", reason });
/** Keys the browser reports for input it handled itself; no keyboard key matches them. */
const UNPLAYABLE_KEYS = new Set(["Unidentified", "Process", "Dead", "Compose"]);
/** The key press that makes an `inputType` that carries no text, as Playwright names keys. */
const EDIT_KEY_FOR_INPUT_TYPE = {
    insertParagraph: "Enter",
    insertLineBreak: "Shift+Enter",
    deleteContentBackward: "Backspace",
    deleteContentForward: "Delete",
    deleteWordBackward: "Control+Backspace",
    deleteWordForward: "Control+Delete",
    historyUndo: "Control+z",
    historyRedo: "Control+Shift+z",
};
/** Input types whose `data` is the text to insert. */
const TEXT_INPUT_TYPES = new Set(["insertText", "insertReplacementText"]);
/** What replays a `beforeinput` that no key press drove. */
export function inputAction(inputType, data) {
    if (TEXT_INPUT_TYPES.has(inputType)) {
        return data === null || data === "" ? { kind: "none", reason: "empty-text" } : { kind: "text", text: data };
    }
    const key = EDIT_KEY_FOR_INPUT_TYPE[inputType];
    return key === undefined ? { kind: "none", reason: "unsupported-input-type" } : { kind: "press", key };
}
/**
 * @param scrollAfterInputMs A scroll this soon after a wheel or key event is its smooth-scroll
 * consequence, played by the browser when the wheel or key is, and not set again.
 */
export function createPlanner(scrollAfterInputMs) {
    let lastDriverT = -Infinity;
    return {
        decide(e) {
            switch (e.type) {
                case "wheel":
                case "keydown": {
                    lastDriverT = e.t;
                    return e.type === "keydown" && UNPLAYABLE_KEYS.has(e.key) ? skip("unreplayable-key") : APPLY;
                }
                case "keyup": {
                    return UNPLAYABLE_KEYS.has(e.key) ? skip("unreplayable-key") : APPLY;
                }
                case "scroll": {
                    return e.t - lastDriverT <= scrollAfterInputMs ? skip("derived-scroll") : APPLY;
                }
                case "viewport": {
                    return skip("viewport-not-replayable");
                }
                case "cancel": {
                    return skip("pointercancel");
                }
                case "beforeinput": {
                    if (e.isComposing)
                        return skip("composing-input");
                    return e.viaKey ? skip("key-driven-input") : APPLY;
                }
                case "input": {
                    return skip("input-observation");
                }
                case "error": {
                    return skip("error-observation");
                }
                case "compositionstart":
                case "compositionupdate": {
                    return skip("composition-observation");
                }
                default: {
                    return APPLY;
                }
            }
        },
    };
}
//# sourceMappingURL=plan.js.map