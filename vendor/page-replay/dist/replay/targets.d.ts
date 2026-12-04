import type { PointerRecEvent, PressTarget } from "../format.js";
/** How the replay finds the element an anchor names. */
export type AnchorBy = string | ((anchor: string) => string);
/** Why a press was aimed at its recorded coordinates though it has a target. */
export type FallbackReason = "target-missing" | "target-ambiguous";
export interface Box {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}
/** The CSS selector for an anchor: `[attr="anchor"]` for an attribute name, else the host's function. */
export declare const anchorSelector: (by: AnchorBy, anchor: string) => string;
/** Where `target` is in `box`: the recorded offset, scaled by how much the box has grown. */
export declare function aimPoint(target: PressTarget, box: Box): {
    readonly x: number;
    readonly y: number;
};
/**
 * The shift each pointer's press carries: how far the replay aims from the recorded spot. A press
 * sets it, and every later event of that pointer up to its release is shifted the same way, so a
 * drag or a double click keeps its shape.
 */
export declare function createShifts(): {
    set(pointerId: number, dx: number, dy: number): void;
    clear(pointerId: number): void;
    /** The event moved by its pointer's shift, or as it was recorded when the pointer has none. */
    apply(e: PointerRecEvent): PointerRecEvent;
    has(pointerId: number): boolean;
};
