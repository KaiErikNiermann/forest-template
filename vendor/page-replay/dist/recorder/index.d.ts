import { type Recording } from "../format.js";
import { type AnchorFn } from "./anchor.js";
export type { AnchorFn } from "./anchor.js";
export interface RecorderOptions {
    /** An element whose own input is not recorded (the recorder's controls). */
    readonly ignore?: Element;
    /** Input on elements matching this selector is not recorded, besides password fields (always). */
    readonly ignoreSelector?: string;
    /** Storage keys starting with one of these are kept in the recording; default none. */
    readonly storagePrefixes?: readonly string[];
    /** A label for a pointer event's target, stored as its `note` (a card id, a widget name). */
    readonly annotate?: (target: Element) => string | undefined;
    /**
     * Names the element a press landed on (`el.closest("[data-src]")?.getAttribute("data-src")`),
     * called with the pressed element and then its ancestors until one gets a name. A `down` or
     * `up` on a named element records `target`: the name, where in the element's box the press was
     * and the box's size, so a replay can aim at the same spot when the layout has moved. The
     * anchored element is the outermost ancestor that gets the same name.
     */
    readonly anchor?: AnchorFn;
    /**
     * Also record page errors while recording: uncaught errors, unhandled rejections and
     * `console.error` calls (wrapped only until `stop()`), and, with `errorSelector`, the text of
     * elements matching that CSS selector at the moment they are added to the page (an error
     * toast). Error text can hold what the page logs, so it is off unless `errors` is true or
     * `errorSelector` is given.
     */
    readonly errors?: boolean;
    readonly errorSelector?: string;
    /**
     * While the focus is on an element whose shadow root cannot be read (a custom element with a
     * closed root, which may hold a password field), key, text and composition events are
     * recorded without their values: that a key was pressed, not which. Default true.
     */
    readonly redactOpaqueFocus?: boolean;
}
export interface Recorder {
    readonly isRecording: () => boolean;
    start(): void;
    /** Stops and returns the recording. */
    stop(): Recording;
}
export interface SaveOptions {
    /** A URL that takes the recording as a JSON POST and answers `{ "path": string }`. */
    readonly endpoint?: string;
    /** File name prefix of the download used when there is no endpoint or it fails. */
    readonly filenamePrefix?: string;
}
/**
 * A CSS selector path to an element: its id when it has one, else the chain of
 * `tag:nth-child(n)` up to the nearest ancestor with an id (or the document element).
 */
export declare function elementPath(element: Element): string;
/** A recorder; nothing is attached to the page until `start()`. */
export declare function createRecorder(options?: RecorderOptions): Recorder;
export declare function saveRecording(rec: Recording, options?: SaveOptions): Promise<string>;
export { RECORDING_VERSION } from "../format.js";
export type { Recording, RecEvent } from "../format.js";
