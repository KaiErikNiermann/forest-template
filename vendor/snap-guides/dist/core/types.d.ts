/** A point or a translation, in the caller's world units. */
export interface Vec {
    readonly x: number;
    readonly y: number;
}
/**
 * An axis-aligned box: `x`/`y` is its top-left corner. `id` names it in the
 * guides it takes part in, so a caller can highlight the boxes a guide passes
 * through.
 */
export interface Box {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly id?: string;
}
/** `x` snaps horizontal positions (guides are vertical lines), `y` vertical ones. */
export type Axis = "x" | "y";
/** What a snap point is on its box: a corner (edge) or its centre. */
export type Role = "edge" | "center";
export interface SnapPoint extends Vec {
    readonly role: Role;
    readonly id?: string;
}
/**
 * One alignment to draw: a line across every point that shares a coordinate.
 * For `axis: "x"` it is the vertical line `x = at`, for `axis: "y"` the
 * horizontal line `y = at`; `points` are sorted along it, so the first and last
 * are its ends. `role` is `"center"` only when centres meet centres; any
 * alignment involving an edge is `"edge"`.
 */
export interface Guide {
    readonly axis: Axis;
    readonly at: number;
    readonly role: Role;
    readonly points: readonly Vec[];
    /** The reference boxes the guide passes through (those that have an `id`). */
    readonly ids: readonly string[];
}
export interface SnapResult {
    /** Add this to the moving boxes' positions to snap them. Zero on an axis that did not snap. */
    readonly offset: Vec;
    /** The alignments the snapped boxes now have, to draw while they move. */
    readonly guides: readonly Guide[];
}
/** Every distance here is in screen pixels; `snap` divides by the zoom it is given. */
export interface SnapOptions {
    /** How close a point must come to snap. Default 8 (as in Excalidraw). */
    readonly threshold?: number;
    /** Snap and draw centres as well as edges. Default true. */
    readonly centers?: boolean;
    /**
     * Which snap points may line up. `"any"` (default, as in Excalidraw) lets a
     * centre meet an edge, such as one box's middle on another's top. `"same"`
     * matches edges only with edges and centres only with centres, as the
     * tikz-editor's redesign does to keep every guide obvious.
     */
    readonly roles?: "any" | "same";
    /**
     * Among targets within reach, keep only the nearest cluster: candidates are
     * taken in order of distance and the list is cut where the distance jumps by
     * more than this. A far box that wins on offset by a hair then loses to the
     * near one. Default 200 (Excalidraw PR #11316). `Infinity` turns it off.
     */
    readonly clusterBreak?: number;
    /**
     * A held snap is let go only past `release` times the threshold, so it does
     * not flicker at the edge of its reach. Default 1.5. 1 turns it off.
     */
    readonly release?: number;
    /** A new target replaces a held one only when it is this much nearer. Default 2. */
    readonly switchAdvantage?: number;
}
