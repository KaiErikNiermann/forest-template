import type { Box, SnapOptions, SnapPoint, SnapResult } from "./types.js";
/** Coordinates closer than this are the same coordinate. */
export declare const EPSILON = 0.000001;
/** Rounds away float noise, so equal coordinates compare and key as equal. */
export declare const roundCoordinate: (value: number) => number;
/** The four corners (edge role) and, with `centers`, the centre of a box. */
export declare const boxPoints: (box: Box, centers?: boolean) => SnapPoint[];
/** The smallest box holding all of `boxes`, which move together. */
export declare const unionBox: (boxes: readonly Box[]) => Box;
export interface Snapper {
    /**
     * Snap `moving` (one box, or several that move as one) to `references`.
     * `zoom` is screen pixels per world unit, so the options' pixel distances
     * stay the same on screen at any zoom. Call it on every move of one gesture,
     * with the unsnapped position; the snapper remembers what it held.
     */
    snap: (moving: Box | readonly Box[], references: readonly Box[], zoom?: number) => SnapResult;
    /** Forget the held snap; call it when the gesture ends. */
    reset: () => void;
}
/** A snapper for one gesture at a time, with hysteresis between calls. */
export declare const createSnapper: (options?: SnapOptions) => Snapper;
/** One-off snap with no memory between calls; use `createSnapper` during a drag. */
export declare const snapBoxes: (moving: Box | readonly Box[], references: readonly Box[], options?: SnapOptions & {
    readonly zoom?: number;
}) => SnapResult;
