import { type Node, type NodeTargetEventWithPointer } from "@xyflow/svelte";
import { type Guide, type SnapOptions } from "../core/index.js";
type DragEvent = MouseEvent | TouchEvent;
export interface NodeSnapOptions<NodeType extends Node = Node> extends SnapOptions {
    /** The nodes a dragged node may snap to. Default: every node not being dragged and not hidden. */
    readonly snapTo?: (node: NodeType) => boolean;
    /** While this holds for the drag's pointer event, snapping is off. Default: Alt is held. */
    readonly suspend?: (event: DragEvent) => boolean;
}
export interface NodeSnap<NodeType extends Node = Node> {
    /** The guides to draw now; hand them to `<SnapGuides>`. Empty between drags. */
    readonly guides: readonly Guide[];
    /** Pass to `<SvelteFlow onnodedrag>`. */
    readonly onnodedrag: NodeTargetEventWithPointer<DragEvent, NodeType>;
    /** Pass to `<SvelteFlow onnodedragstop>`. */
    readonly onnodedragstop: NodeTargetEventWithPointer<DragEvent, NodeType>;
}
/**
 * Create the drag handlers and the live guides. Call it during the init of a
 * component inside `<SvelteFlow>` or a `<SvelteFlowProvider>`, as for
 * `useSvelteFlow`.
 */
export declare const useNodeSnap: <NodeType extends Node = Node>(options?: NodeSnapOptions<NodeType>) => NodeSnap<NodeType>;
export {};
