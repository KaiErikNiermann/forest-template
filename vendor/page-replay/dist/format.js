// The recording format: what the recorder (browser) writes and the replayer (Node) reads. Pure
// types, one version constant and a validator; no DOM and no Node imports, so a host page can
// bundle it.
/**
 * Format version of a recording; bump it whenever the shape changes incompatibly. Added optional
 * fields and event types (a press `target`, `error` events) are not incompatible: a recording
 * without them is still a version 1 recording.
 */
export const RECORDING_VERSION = 1;
const POINTER_FIELDS = {
    x: "number",
    y: "number",
    button: "number",
    buttons: "number",
    pointerId: "number",
    pointerType: "string",
    isPrimary: "boolean",
    pressure: "number",
    width: "number",
    height: "number",
};
const KEY_FIELDS = {
    key: "string",
    code: "string",
    keyCode: "number",
    repeat: "boolean",
    isComposing: "boolean",
};
const INPUT_FIELDS = {
    inputType: "string",
    data: "string|null",
    isComposing: "boolean",
    viaKey: "boolean",
    target: "string",
};
/** Required fields (beyond `t`) of every event type, with their kinds. */
const EVENT_FIELDS = {
    move: POINTER_FIELDS,
    down: POINTER_FIELDS,
    up: POINTER_FIELDS,
    cancel: POINTER_FIELDS,
    wheel: { x: "number", y: "number", dx: "number", dy: "number" },
    scroll: { target: "string", x: "number", y: "number" },
    resize: { w: "number", h: "number" },
    viewport: { w: "number", h: "number", scale: "number", left: "number", top: "number" },
    keydown: KEY_FIELDS,
    keyup: KEY_FIELDS,
    beforeinput: INPUT_FIELDS,
    input: INPUT_FIELDS,
    compositionstart: { data: "string" },
    compositionupdate: { data: "string" },
    compositionend: { data: "string" },
    error: { source: "string", message: "string" },
};
const TARGET_FIELDS = { anchor: "string", dx: "number", dy: "number", w: "number", h: "number" };
const isRecord = (v) => typeof v === "object" && v !== null;
const isEventType = (v) => typeof v === "string" && Object.hasOwn(EVENT_FIELDS, v);
const isPointerType = (type) => type === "move" || type === "down" || type === "up" || type === "cancel";
function isKind(value, kind) {
    return kind === "string|null" ? value === null || typeof value === "string" : typeof value === kind;
}
function checkFields(where, obj, fields) {
    for (const [name, kind] of Object.entries(fields)) {
        if (!isKind(obj[name], kind))
            throw new Error(`${where}: "${name}" must be ${kind}`);
    }
}
function checkEvent(e, i, previousT) {
    const where = `events[${String(i)}]`;
    if (!isRecord(e))
        throw new TypeError(`${where}: not an object`);
    if (!isEventType(e["type"]))
        throw new Error(`${where}: unknown type ${String(e["type"])}`);
    const t = e["t"];
    if (typeof t !== "number" || !Number.isFinite(t))
        throw new TypeError(`${where}: "t" must be a number`);
    if (t < previousT)
        throw new Error(`${where}: time goes backwards (${String(t)} < ${String(previousT)})`);
    checkFields(where, e, EVENT_FIELDS[e["type"]]);
    const target = e["target"];
    if (target !== undefined && isPointerType(e["type"])) {
        if (!isRecord(target))
            throw new TypeError(`${where}: "target" must be an object`);
        checkFields(`${where}.target`, target, TARGET_FIELDS);
    }
    return t;
}
const HEADER_FIELDS = {
    url: "string",
    startedAt: "string",
    userAgent: "string",
    hasTouch: "boolean",
    durationMs: "number",
};
/**
 * Checks that parsed JSON is a recording of this version and returns it typed. Throws an error
 * naming the first field that is wrong, so a file from another version or tool fails loudly.
 */
export function parseRecording(json) {
    if (!isRecord(json))
        throw new TypeError("recording: not an object");
    if (json["version"] !== RECORDING_VERSION)
        throw new Error(`recording: version ${String(json["version"])} is not ${String(RECORDING_VERSION)}`);
    checkFields("recording", json, HEADER_FIELDS);
    const { viewport, scroll, storage, events } = json;
    if (!isRecord(viewport))
        throw new TypeError("recording: viewport missing");
    checkFields("viewport", viewport, { w: "number", h: "number", dpr: "number" });
    if (!isRecord(scroll))
        throw new TypeError("recording: scroll missing");
    checkFields("scroll", scroll, { x: "number", y: "number" });
    if (!isRecord(storage) || !isRecord(storage["local"]) || !isRecord(storage["session"]))
        throw new TypeError("recording: storage.local and storage.session are required");
    if (!Array.isArray(events))
        throw new TypeError("recording: events must be an array");
    let previousT = 0;
    for (const [i, e] of events.entries())
        previousT = checkEvent(e, i, previousT);
    return json;
}
/** Whether an event is a pointer event (`move`, `down`, `up` or `cancel`). */
export const isPointerEvent = (e) => isPointerType(e.type);
/** Whether an event is a recorded page error. */
export const isErrorEvent = (e) => e.type === "error";
//# sourceMappingURL=format.js.map