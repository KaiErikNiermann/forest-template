/**
 * Format version of a recording; bump it whenever the shape changes incompatibly. Added optional
 * fields and event types (a press `target`, `error` events) are not incompatible: a recording
 * without them is still a version 1 recording.
 */
export declare const RECORDING_VERSION = 1;
interface Timed {
    /** Milliseconds since the recording started. */
    readonly t: number;
}
export type PointerPhase = "move" | "down" | "up" | "cancel";
/**
 * What a press landed on, as the host's `anchor` option named it: the anchor, where in the
 * anchored element's box the press was (CSS px from its top left corner) and the box's size then,
 * so a replay can aim at the same spot after the layout has moved or resized the element.
 */
export interface PressTarget {
    readonly anchor: string;
    readonly dx: number;
    readonly dy: number;
    readonly w: number;
    readonly h: number;
}
export interface PointerRecEvent extends Timed {
    readonly type: PointerPhase;
    readonly x: number;
    readonly y: number;
    readonly button: number;
    readonly buttons: number;
    readonly pointerId: number;
    /** "mouse", "pen" or "touch". */
    readonly pointerType: string;
    readonly isPrimary: boolean;
    readonly pressure: number;
    /** Contact size in CSS px (touch and pen; 1 for a mouse). */
    readonly width: number;
    readonly height: number;
    /** The host's own annotation of the target, from the recorder's `annotate` option. */
    readonly note?: string;
    /** The anchored element a press (`down`, `up`) landed on, from the recorder's `anchor` option. */
    readonly target?: PressTarget;
}
export interface WheelRecEvent extends Timed {
    readonly type: "wheel";
    readonly x: number;
    readonly y: number;
    /** Pixels (lines and pages are converted when recording). */
    readonly dx: number;
    readonly dy: number;
}
export interface ScrollRecEvent extends Timed {
    readonly type: "scroll";
    /** "window", or a CSS selector path of the scrolled element. */
    readonly target: string;
    readonly x: number;
    readonly y: number;
}
export interface ResizeRecEvent extends Timed {
    readonly type: "resize";
    readonly w: number;
    readonly h: number;
}
/** The visual viewport (pinch zoom, the on-screen keyboard); recorded, not replayable. */
export interface ViewportRecEvent extends Timed {
    readonly type: "viewport";
    readonly w: number;
    readonly h: number;
    readonly scale: number;
    readonly left: number;
    readonly top: number;
}
export interface KeyRecEvent extends Timed {
    readonly type: "keydown" | "keyup";
    readonly key: string;
    readonly code: string;
    /** The legacy key code; 229 marks a key an IME consumed. */
    readonly keyCode: number;
    readonly repeat: boolean;
    readonly isComposing: boolean;
}
export interface InputRecEvent extends Timed {
    readonly type: "beforeinput" | "input";
    readonly inputType: string;
    readonly data: string | null;
    readonly isComposing: boolean;
    /** A real key press is behind it, so replaying that key press produces it again. */
    readonly viaKey: boolean;
    /** CSS selector path of the editing host. */
    readonly target: string;
}
export interface CompositionRecEvent extends Timed {
    readonly type: "compositionstart" | "compositionupdate" | "compositionend";
    readonly data: string;
}
/** Where a page error was seen. */
export type ErrorSource = "window" | "unhandledrejection" | "console" | "element";
/**
 * A page error, from the recorder's own watch: an uncaught error (`window`), an unhandled promise
 * rejection, a `console.error` call, or text of an element the host's `errorSelector` matched
 * when it was added (`element`). Played back by nothing: a replay reports the errors it sees.
 */
export interface ErrorRecEvent extends Timed {
    readonly type: "error";
    readonly source: ErrorSource;
    readonly message: string;
}
export type RecEvent = PointerRecEvent | WheelRecEvent | ScrollRecEvent | ResizeRecEvent | ViewportRecEvent | KeyRecEvent | InputRecEvent | CompositionRecEvent | ErrorRecEvent;
export type RecEventType = RecEvent["type"];
export interface RecordedStorage {
    readonly local: Readonly<Record<string, string>>;
    readonly session: Readonly<Record<string, string>>;
}
export interface Recording {
    readonly version: number;
    /** Path and query the page was loaded with. */
    readonly url: string;
    readonly startedAt: string;
    readonly userAgent: string;
    readonly viewport: {
        readonly w: number;
        readonly h: number;
        readonly dpr: number;
    };
    /** Whether the device has a touch screen (`navigator.maxTouchPoints > 0`). */
    readonly hasTouch: boolean;
    readonly scroll: {
        readonly x: number;
        readonly y: number;
    };
    /** The storage entries the recorder was asked to keep, restored before the replay. */
    readonly storage: RecordedStorage;
    readonly durationMs: number;
    readonly events: readonly RecEvent[];
}
/**
 * Checks that parsed JSON is a recording of this version and returns it typed. Throws an error
 * naming the first field that is wrong, so a file from another version or tool fails loudly.
 */
export declare function parseRecording(json: unknown): Recording;
/** Whether an event is a pointer event (`move`, `down`, `up` or `cancel`). */
export declare const isPointerEvent: (e: RecEvent) => e is PointerRecEvent;
/** Whether an event is a recorded page error. */
export declare const isErrorEvent: (e: RecEvent) => e is ErrorRecEvent;
export {};
