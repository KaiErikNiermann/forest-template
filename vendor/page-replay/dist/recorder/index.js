// Records what a person does on a page: pointer (mouse, pen, touch), wheel, scroll, keys, text
// input (`beforeinput`/`input` and IME composition), window resize and the visual viewport,
// with timestamps, plus the starting state (URL, viewport, DPR, scroll, chosen storage keys).
// The replayer (Node, `../replay`) plays the recording back through Playwright's real input.
//
//   import { createRecorder, saveRecording } from "page-replay/recorder";
//   const recorder = createRecorder({ storagePrefixes: ["app:"] });
//   recorder.start();
//   ...
//   await saveRecording(recorder.stop());
//
// Nothing here touches the page until `start()`: importing the module only defines functions,
// so a host bundles it (esbuild, iife) without side effects. Nothing typed into a password field
// is recorded: type=password, an autocomplete, name or id that says password or passwd, also
// inside open shadow roots and after a show-password toggle has changed the type. Key, text and
// composition events are dropped while one has the focus, and recorded without their values
// while the focus is in a custom element whose shadow root is closed.
import { RECORDING_VERSION, } from "../format.js";
import { watchPageErrors } from "../page-errors.js";
import { pressTarget } from "./anchor.js";
/**
 * Password fields, by type, by what the autofill hint says they hold, or by a name or id that
 * says so. Always redacted, and remembered once seen (a show-password toggle changes the type).
 */
const SECRET_SELECTOR = [
    'input[type="password" i]',
    'input[autocomplete*="password" i]',
    'input[name*="password" i]',
    'input[id*="password" i]',
    'input[name*="passwd" i]',
    'input[id*="passwd" i]',
].join(", ");
const WHEEL_LINE_PX = 16;
const IME_KEY_CODE = 229;
/** Keys whose key press produces text or an edit, for telling key-driven input from IME input. */
const EDIT_KEYS = new Set(["Enter", "Backspace", "Delete", "Tab"]);
/** Px per wheel delta unit: pixels, lines (16 px) or pages. */
function wheelUnit(mode) {
    if (mode === WheelEvent.DOM_DELTA_LINE)
        return WHEEL_LINE_PX;
    if (mode === WheelEvent.DOM_DELTA_PAGE)
        return innerHeight;
    return 1;
}
/**
 * A focused custom element with no readable shadow root: its root is closed (or it has none),
 * and what has the focus inside cannot be told, so it may be a password field.
 */
const isOpaqueHost = (el) => el.shadowRoot === null && el.localName.includes("-") && !el.isContentEditable;
function pickStorage(getStore, prefixes) {
    const out = {};
    if (prefixes.length === 0)
        return out;
    try {
        // The property getter itself throws when storage is blocked (opaque origin, privacy mode).
        const store = getStore();
        for (const key of Object.keys(store)) {
            const value = store.getItem(key);
            if (value !== null && prefixes.some((p) => key.startsWith(p)))
                out[key] = value;
        }
    }
    catch {
        // Storage can be blocked; the recording then just carries none.
    }
    return out;
}
/**
 * A CSS selector path to an element: its id when it has one, else the chain of
 * `tag:nth-child(n)` up to the nearest ancestor with an id (or the document element).
 */
export function elementPath(element) {
    const parts = [];
    let node = element;
    while (node && node !== document.documentElement) {
        if (node.id !== "") {
            parts.unshift(`#${CSS.escape(node.id)}`);
            break;
        }
        const parent = node.parentElement;
        const index = parent ? [...parent.children].indexOf(node) + 1 : 1;
        parts.unshift(`${node.localName}:nth-child(${String(index)})`);
        node = parent;
    }
    return parts.join(" > ") || "html";
}
const targetElement = (target) => {
    if (target instanceof Element)
        return target;
    return target instanceof Node ? target.parentElement : null;
};
function snapshot(prefixes) {
    return { local: pickStorage(() => localStorage, prefixes),
        session: pickStorage(() => sessionStorage, prefixes), };
}
/** A recorder; nothing is attached to the page until `start()`. */
export function createRecorder(options = {}) {
    const ignoreSelector = options.ignoreSelector ?? "";
    const prefixes = options.storagePrefixes ?? [];
    const redactOpaque = options.redactOpaqueFocus ?? true;
    let events = [];
    let t0 = 0;
    let header;
    let controller;
    const watchErrors = options.errors === true || options.errorSelector !== undefined;
    /** The key press that currently drives text input, if any. */
    let drivingKey;
    const now = () => Math.round((performance.now() - t0) * 10) / 10;
    /** Every element seen as a password field, which stays one when its type changes. */
    const secrets = new WeakSet();
    const isSecret = (el) => {
        if (secrets.has(el))
            return true;
        if (!el.matches(SECRET_SELECTOR))
            return false;
        secrets.add(el);
        return true;
    };
    const typeWatcher = new MutationObserver((records) => {
        for (const r of records) {
            if (r.oldValue?.toLowerCase() === "password" && r.target instanceof Element)
                secrets.add(r.target);
        }
    });
    const watch = (root) => {
        typeWatcher.observe(root, { attributes: true, attributeFilter: ["type"], attributeOldValue: true, subtree: true });
        for (const el of root.querySelectorAll(SECRET_SELECTOR))
            secrets.add(el);
        for (const el of root.querySelectorAll("*"))
            if (el.shadowRoot)
                watch(el.shadowRoot);
    };
    /** The focused element, looking into the shadow roots that can be read. */
    const deepActiveElement = () => {
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement)
            el = el.shadowRoot.activeElement;
        return el;
    };
    /**
     * What to do with an event. The real target is the first of the composed path: for an event
     * from inside a shadow root `event.target` is only the host. Key, text and composition events
     * are dropped while a secret field has the focus, and redacted while the focus is somewhere
     * that cannot be inspected.
     */
    const classify = (e, isTextual = false) => {
        const path = e.composedPath();
        const el = targetElement(path[0] ?? e.target);
        if (el === null)
            return "keep";
        if (options.ignore !== undefined && path.includes(options.ignore))
            return "drop";
        if (isSecret(el) || (ignoreSelector !== "" && el.closest(ignoreSelector) !== null))
            return "drop";
        if (!isTextual)
            return "keep";
        const focus = deepActiveElement();
        if (focus === null)
            return "keep";
        if (isSecret(focus))
            return "drop";
        return redactOpaque && isOpaqueHost(focus) ? "redact" : "keep";
    };
    const isIgnored = (e) => classify(e) === "drop";
    const push = (event) => {
        events.push(event);
    };
    const onPointer = (type) => (e) => {
        if (isIgnored(e))
            return;
        const el = targetElement(e.composedPath()[0] ?? e.target);
        const note = el ? options.annotate?.(el) : undefined;
        const target = el && options.anchor && (type === "down" || type === "up")
            ? pressTarget(el, options.anchor, e.clientX, e.clientY)
            : undefined;
        push({
            t: now(),
            type,
            x: e.clientX,
            y: e.clientY,
            button: e.button,
            buttons: e.buttons,
            pointerId: e.pointerId,
            pointerType: e.pointerType,
            isPrimary: e.isPrimary,
            pressure: e.pressure,
            width: e.width,
            height: e.height,
            ...(note !== undefined && { note }),
            ...(target !== undefined && { target }),
        });
    };
    const onWheel = (e) => {
        if (isIgnored(e))
            return;
        const k = wheelUnit(e.deltaMode);
        push({ t: now(), type: "wheel", x: e.clientX, y: e.clientY, dx: e.deltaX * k, dy: e.deltaY * k });
    };
    const onScroll = (e) => {
        const el = e.target instanceof Element ? e.target : undefined;
        if (el && isIgnored(e))
            return;
        push(el
            ? { t: now(), type: "scroll", target: elementPath(el), x: el.scrollLeft, y: el.scrollTop }
            : { t: now(), type: "scroll", target: "window", x: scrollX, y: scrollY });
    };
    const onResize = () => {
        push({ t: now(), type: "resize", w: innerWidth, h: innerHeight });
    };
    const onVisualViewport = () => {
        const v = visualViewport;
        if (!v)
            return;
        push({
            t: now(),
            type: "viewport",
            w: v.width,
            h: v.height,
            scale: v.scale,
            left: v.offsetLeft,
            top: v.offsetTop,
        });
    };
    const onKey = (type) => (e) => {
        const verdict = classify(e, true);
        if (verdict === "drop")
            return;
        if (verdict === "redact") {
            push({ t: now(), type, key: "Unidentified", code: "", keyCode: 0, repeat: false, isComposing: false });
            return;
        }
        const drives = !e.isComposing &&
            // keyCode is deprecated, but 229 is the only mark of a key an IME consumed.
            // eslint-disable-next-line sonarjs/deprecation, @typescript-eslint/no-deprecated, unicorn/prefer-keyboard-event-key
            e.keyCode !== IME_KEY_CODE &&
            !e.ctrlKey &&
            !e.metaKey &&
            (e.key.length === 1 || EDIT_KEYS.has(e.key));
        if (type === "keydown" && drives)
            drivingKey = e.key;
        else if (type === "keyup" && drivingKey === e.key)
            drivingKey = undefined;
        push({
            t: now(),
            type,
            key: e.key,
            code: e.code,
            // eslint-disable-next-line sonarjs/deprecation, @typescript-eslint/no-deprecated, unicorn/prefer-keyboard-event-key
            keyCode: e.keyCode,
            repeat: e.repeat,
            isComposing: e.isComposing,
        });
    };
    const onInput = (type) => (e) => {
        if (!(e instanceof InputEvent))
            return;
        const verdict = classify(e, true);
        if (verdict === "drop")
            return;
        if (verdict === "redact") {
            const isComposing = e.isComposing;
            push({ t: now(), type, inputType: e.inputType, data: null, isComposing, viaKey: false, target: "" });
            return;
        }
        const el = targetElement(e.composedPath()[0] ?? e.target);
        push({
            t: now(),
            type,
            inputType: e.inputType,
            data: e.data,
            isComposing: e.isComposing,
            viaKey: drivingKey !== undefined && !e.isComposing,
            target: el ? elementPath(el) : "",
        });
    };
    const onComposition = (type) => (e) => {
        if (!(e instanceof CompositionEvent))
            return;
        const verdict = classify(e, true);
        if (verdict !== "drop")
            push({ t: now(), type, data: verdict === "redact" ? "" : e.data });
    };
    /** Records page errors until `signal` aborts, when asked to by the options. */
    function watchErrorsUntil(signal) {
        if (!watchErrors)
            return;
        const stopWatch = watchPageErrors({
            ...(options.errorSelector !== undefined && { selector: options.errorSelector }),
            report: (source, message) => {
                push({ t: now(), type: "error", source, message });
            },
        });
        signal.addEventListener("abort", stopWatch);
    }
    function listen(signal) {
        const opts = { capture: true, passive: true, signal };
        watch(document);
        signal.addEventListener("abort", () => {
            typeWatcher.disconnect();
        });
        // First sight of a field in a shadow root: watch its root for type changes too.
        addEventListener("focusin", (e) => {
            const el = targetElement(e.composedPath()[0] ?? e.target);
            const root = el?.getRootNode();
            if (el && isSecret(el) && root instanceof ShadowRoot)
                watch(root);
        }, opts);
        for (const type of ["move", "down", "up", "cancel"])
            addEventListener(`pointer${type}`, onPointer(type), opts);
        addEventListener("wheel", onWheel, opts);
        // Capture reaches scrolls of elements too, which do not bubble.
        addEventListener("scroll", onScroll, opts);
        // The window's size is what the replay sets, so the window's own event is the record.
        // eslint-disable-next-line unicorn/prefer-observer-apis
        addEventListener("resize", onResize, opts);
        visualViewport?.addEventListener("resize", onVisualViewport, { signal });
        visualViewport?.addEventListener("scroll", onVisualViewport, { signal });
        addEventListener("keydown", onKey("keydown"), opts);
        addEventListener("keyup", onKey("keyup"), opts);
        addEventListener("beforeinput", onInput("beforeinput"), opts);
        addEventListener("input", onInput("input"), opts);
        for (const type of ["compositionstart", "compositionupdate", "compositionend"])
            addEventListener(type, onComposition(type), opts);
    }
    return {
        isRecording: () => header !== undefined,
        start() {
            controller?.abort();
            events = [];
            drivingKey = undefined;
            t0 = performance.now();
            header = {
                version: RECORDING_VERSION,
                url: location.pathname + location.search,
                startedAt: new Date().toISOString(),
                userAgent: navigator.userAgent,
                viewport: { w: innerWidth, h: innerHeight, dpr: globalThis.devicePixelRatio || 1 },
                hasTouch: navigator.maxTouchPoints > 0,
                scroll: { x: scrollX, y: scrollY },
                storage: snapshot(prefixes),
            };
            controller = new AbortController();
            listen(controller.signal);
            watchErrorsUntil(controller.signal);
        },
        stop() {
            controller?.abort();
            const h = header;
            header = undefined;
            if (!h)
                throw new Error("recorder: stop without start");
            // Some engines report no touch points even when touch input arrives (Firefox under test).
            const hasTouch = h.hasTouch || events.some((e) => "pointerType" in e && e.pointerType === "touch");
            return { ...h, hasTouch, durationMs: now(), events };
        },
    };
}
/**
 * Saves a recording: POSTed to `options.endpoint` when that takes it, else downloaded as a file.
 * Resolves to where it went.
 */
/** How long a save to a recordings endpoint may take before it falls back to a download, ms. */
const SAVE_TIMEOUT_MS = 10_000;
export async function saveRecording(rec, options = {}) {
    const body = JSON.stringify(rec);
    if (options.endpoint !== undefined) {
        try {
            // Bounded: a server that never answers would otherwise hold the save, and its download fallback, forever.
            const res = await fetch(options.endpoint, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body,
                signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
            });
            if (res.ok) {
                const answer = (await res.json());
                if (typeof answer.path === "string")
                    return answer.path;
            }
        }
        catch {
            // Not a server that takes recordings: fall through to a download.
        }
    }
    const name = `${options.filenamePrefix ?? "recording"}-${rec.startedAt.replaceAll(/[:.]/g, "-")}.json`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([body], { type: "application/json" }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    return `downloaded ${name}`;
}
export { RECORDING_VERSION } from "../format.js";
//# sourceMappingURL=index.js.map