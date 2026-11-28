/**
 * @appulsauce/snap-guides: alignment snapping over plain boxes, with no
 * framework or DOM. Adapters (`@appulsauce/snap-guides/xyflow-svelte`) feed it
 * the boxes of a particular editor and draw its guides.
 */
export { EPSILON, boxPoints, createSnapper, roundCoordinate, snapBoxes, unionBox, type Snapper } from "./snap.js";
export type { Axis, Box, Guide, Role, SnapOptions, SnapPoint, SnapResult, Vec } from "./types.js";
