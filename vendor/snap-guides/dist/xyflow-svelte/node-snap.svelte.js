/*
 * Snapping for dragged Svelte Flow nodes, built on the core snapper.
 *
 * xyflow recomputes a dragged node's position from the pointer on every move
 * and queues it as a change; `onnodedrag` runs after that, so a snapped
 * position queued here lands later in the same batch and wins. A held snap
 * often leaves the position unchanged from the last frame, which
 * `useSvelteFlow().updateNode` would skip as a no-op, so this writes through
 * the store's `updateNodePositions`, which always queues. When the drag ends
 * xyflow queues its own unsnapped positions once more, before
 * `onnodedragstop`; that handler queues the snapped ones again after them.
 *
 * Assumes the default node origin [0, 0] (a node's position is its top-left).
 * The guides component reads the zoom the same way, through a derived store.
 */
import { useSvelteFlowStore, } from "@xyflow/svelte";
import { createSnapper } from "../core/index.js";
const ZERO = { x: 0, y: 0 };
/**
 * Create the drag handlers and the live guides. Call it during the init of a
 * component inside `<SvelteFlow>` or a `<SvelteFlowProvider>`, as for
 * `useSvelteFlow`.
 */
export const useNodeSnap = (options = {}) => {
    // Under a <SvelteFlowProvider> the context first holds a placeholder store,
    // replaced when <SvelteFlow> mounts; a plain call here would keep the empty
    // placeholder. Deriving it re-reads the current one, as useSvelteFlow does.
    const store = $derived(useSvelteFlowStore());
    const snapper = createSnapper(options);
    const snapTo = options.snapTo ?? (() => true);
    const suspend = options.suspend ?? ((event) => event.altKey);
    let guides = $state.raw([]);
    /** The offset the last drag frame applied, re-applied when the drag ends. */
    let last = ZERO;
    const size = (internal) => {
        const width = internal.measured.width ?? internal.width;
        const height = internal.measured.height ?? internal.height;
        return width === undefined || height === undefined ? null : { width, height };
    };
    /** A dragged node's box, from the position xyflow just computed for it. */
    const draggedBox = (node) => {
        const internal = store.nodeLookup.get(node.id);
        const dims = internal ? size(internal) : null;
        if (!dims)
            return null;
        const parent = node.parentId === undefined ? undefined : store.nodeLookup.get(node.parentId);
        const origin = parent?.internals.positionAbsolute ?? ZERO;
        return { x: origin.x + node.position.x, y: origin.y + node.position.y, ...dims, id: node.id };
    };
    const referenceBoxes = (dragged) => {
        const boxes = [];
        for (const internal of store.nodeLookup.values()) {
            const dims = size(internal);
            if (!dims || dragged.includes(internal.id) || internal.hidden || !snapTo(internal.internals.userNode))
                continue;
            const { x, y } = internal.internals.positionAbsolute;
            boxes.push({ x, y, ...dims, id: internal.id });
        }
        return boxes;
    };
    /** Queue `nodes` at their positions plus `offset`, after xyflow's own change. */
    const place = (nodes, offset, dragging) => {
        const entries = [];
        for (const node of nodes) {
            const internal = store.nodeLookup.get(node.id);
            const dims = internal ? size(internal) : null;
            if (!internal || !dims)
                continue;
            const position = { x: node.position.x + offset.x, y: node.position.y + offset.y };
            entries.push([
                node.id,
                { id: node.id, position, distance: ZERO, measured: dims, internals: { positionAbsolute: internal.internals.positionAbsolute } },
            ]);
        }
        // A throwaway argument, never read reactively; SvelteMap would only add cost.
        // eslint-disable-next-line svelte/prefer-svelte-reactivity
        store.updateNodePositions(new Map(entries), dragging);
    };
    const stop = () => {
        snapper.reset();
        guides = [];
        last = ZERO;
    };
    return {
        get guides() {
            return guides;
        },
        onnodedrag: ({ nodes, event }) => {
            if (suspend(event)) {
                stop();
                return;
            }
            const moving = nodes.flatMap((n) => draggedBox(n) ?? []);
            if (moving.length === 0)
                return;
            const ids = nodes.map((n) => n.id);
            const result = snapper.snap(moving, referenceBoxes(ids), store.viewport.zoom);
            guides = result.guides;
            last = result.offset;
            if (last.x !== 0 || last.y !== 0)
                place(nodes, last, true);
        },
        onnodedragstop: ({ nodes }) => {
            if (last.x !== 0 || last.y !== 0)
                place(nodes, last, false);
            stop();
        },
    };
};
