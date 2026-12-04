import type { RecEvent } from "../format.js";
export type SkipReason = "viewport-not-replayable" | "derived-scroll" | "key-driven-input" | "composing-input" | "input-observation" | "composition-observation" | "error-observation" | "unreplayable-key" | "unsupported-input-type" | "empty-text" | "pointercancel";
export type Decision = {
    readonly kind: "apply";
} | {
    readonly kind: "skip";
    readonly reason: SkipReason;
};
export type InputAction = {
    readonly kind: "text";
    readonly text: string;
} | {
    readonly kind: "press";
    readonly key: string;
} | {
    readonly kind: "none";
    readonly reason: SkipReason;
};
/** What replays a `beforeinput` that no key press drove. */
export declare function inputAction(inputType: string, data: string | null): InputAction;
export interface Planner {
    /** Decides one event; call in recorded order. */
    decide(e: RecEvent): Decision;
}
/**
 * @param scrollAfterInputMs A scroll this soon after a wheel or key event is its smooth-scroll
 * consequence, played by the browser when the wheel or key is, and not set again.
 */
export declare function createPlanner(scrollAfterInputMs: number): Planner;
