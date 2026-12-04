// Watches a page for errors, in the page: uncaught errors, unhandled promise rejections,
// `console.error` calls and the text of elements a host-chosen selector matches when they are
// added. The recorder runs it while recording; the replayer runs the very same function in the
// replayed page (`page.evaluate(watchPageErrors, ...)`), so what is recorded and what is
// replayed are worded alike.
//
// `watchPageErrors` is serialised by Playwright with `Function.prototype.toString` for that, so
// it must stay self-contained: no module-level constant, helper or import may be referenced
// from inside it.
/** Starts watching; the returned function stops it and puts `console.error` back. */
export function watchPageErrors(options = {}) {
    const maxLength = 1000;
    const kept = [];
    const report = options.report ??
        ((source, message) => {
            kept.push({ source, message, at: performance.now() });
        });
    let active = true;
    // Inside the function on purpose: the replayer sends this function's source to the page.
    const describe = (value) => {
        if (typeof value === "string")
            return value;
        if (value instanceof Error)
            return `${value.name}: ${value.message}`;
        try {
            // JSON.stringify answers undefined for undefined, a function or a symbol.
            const json = JSON.stringify(value);
            return json === undefined ? String(value) : json;
        }
        catch {
            return String(value);
        }
    };
    const emit = (source, message) => {
        if (active && message !== "")
            report(source, message.slice(0, maxLength));
    };
    const onError = (e) => {
        // Capture also sees a resource that failed to load: an Event, not an ErrorEvent.
        if (e instanceof ErrorEvent)
            emit("window", e.message === "" ? describe(e.error) : e.message);
    };
    const onRejection = (e) => {
        emit("unhandledrejection", describe(e.reason));
    };
    const original = console.error;
    const wrapper = (...args) => {
        emit("console", args.map((a) => describe(a)).join(" "));
        original.apply(console, args);
    };
    const { selector } = options;
    const observer = selector === undefined
        ? undefined
        : new MutationObserver((records) => {
            const added = records.flatMap((r) => [...r.addedNodes]);
            for (const node of added) {
                if (!(node instanceof Element))
                    continue;
                const matched = node.matches(selector) ? [node] : [...node.querySelectorAll(selector)];
                for (const el of matched)
                    emit("element", el.textContent.trim());
            }
        });
    addEventListener("error", onError, true);
    addEventListener("unhandledrejection", onRejection);
    console.error = wrapper;
    observer?.observe(document, { childList: true, subtree: true });
    const stop = () => {
        if (!active)
            return;
        active = false;
        removeEventListener("error", onError, true);
        removeEventListener("unhandledrejection", onRejection);
        observer?.disconnect();
        // Someone who wrapped console.error after us keeps the chain; ours then only passes through.
        if (console.error === wrapper)
            console.error = original;
    };
    if (options.report === undefined)
        Reflect.set(globalThis, "__page_replay_watch__", { events: kept, stop });
    return stop;
}
//# sourceMappingURL=page-errors.js.map