<script lang="ts">
  import "@appulsauce/ninja-keys";
  import type { NinjaKeys } from "@appulsauce/ninja-keys";
  import { SnapGuides, useNodeSnap } from "@appulsauce/snap-guides/xyflow-svelte";
  import {
    Background,
    ConnectionMode,
    Controls,
    MiniMap,
    Panel,
    Position,
    SvelteFlow,
    useConnection,
    useSvelteFlow,
    type Edge,
    type NodeTypes,
    type OnConnectEnd,
    type OnConnectStartParams,
    type XYPosition,
  } from "@xyflow/svelte";
  import { onMount } from "svelte";
  import { entryLabel, type ForestEntry } from "../dev/javascript-source/forest-entry";
  import AnchorNode from "./AnchorNode.svelte";
  import { setBoard, treeActions, type BoardNode, type TreeFlowNode } from "./board";
  import { watchDwell, type Dwell } from "./dwell";
  import LinkPalette from "./LinkPalette.svelte";
  import { loadBoard, saveBoard, SIDE_IDS, storageKey, type SavedBoard } from "./persist";
  import Toolbar from "./Toolbar.svelte";
  import TreeNode from "./TreeNode.svelte";

  /** A new tree node's size in flow units; NodeResizer changes it from there. */
  const NODE_W = 560;
  const NODE_H = 440;
  /** Space between a node and the tree opened from one of its links. */
  const GAP = 80;
  /** How far each further tree opened from the same node steps down. */
  const STEP = 48;
  /** Holding a dragged edge this still (px) over empty canvas drops it there
   *  and opens the link palette, after the delay below. */
  const DWELL_TOLERANCE = 10;
  /** The ring shows after this share of the delay, at most 250 ms in. */
  const RING_AFTER = { share: 0.25, max: 250 } as const;
  /**
   * The delay, in ms, set by the dev panel's "Edge drop" slider
   * (src/dev/theme-ui.ts, RANGES), 0 to 3000; 0 drops the edge on release
   * over empty canvas instead. Read at each drag, so a change applies to the
   * next one.
   */
  const EDGE_DROP_KEY = "forester-flow-edge-drop-ms";
  const EDGE_DROP_DEFAULT = 1000;
  const edgeDropDelay = (): number => {
    try {
      const raw = localStorage.getItem(EDGE_DROP_KEY);
      const ms = raw === null ? Number.NaN : Number(raw);
      return Number.isFinite(ms) && ms >= 0 ? ms : EDGE_DROP_DEFAULT;
    } catch {
      return EDGE_DROP_DEFAULT;
    }
  };
  /** Window events with the dev server's split view: a tree to show on the board, and the tree chosen on it. */
  const OPEN_TREE_EVENT = "forester:open-tree";
  const SELECT_TREE_EVENT = "forester:board-select";
  const ANCHOR_ID = "edge-anchor";
  const ANCHOR_SIZE = 10;

  /** Edits settle this long (ms) before the board is written to storage. */
  const SAVE_AFTER = 300;
  const BOARD_KEY = storageKey(window.location.pathname);
  /** Read once, up front: the view can then start where it was left. */
  const saved = loadBoard(BOARD_KEY);
  const initialViewport = saved?.viewport ?? { x: 0, y: 0, zoom: 1 };

  const nodeTypes: NodeTypes = { tree: TreeNode, anchor: AnchorNode };
  const flow = useSvelteFlow<BoardNode>();
  const connection = useConnection();
  /** Dragged tree nodes snap their edges and centres to other trees' (Alt turns it off). */
  const snap = useNodeSnap<BoardNode>({ snapTo: (node) => node.type === "tree" });

  let nodes = $state.raw<BoardNode[]>([]);
  let edges = $state.raw<Edge[]>([]);
  let entries = $state.raw<ForestEntry[]>([]);
  let palette = $state<NinjaKeys>();
  let loadError = $state<string | null>(null);
  /** Set while the view pans, a node is dragged or resized, or an edge is
   *  drawn; the nodes' iframes then let the pointer through, or they would
   *  swallow the drag. */
  let moving = $state(false);
  /** The dwell ring under a held edge, while the pause counts down. */
  let ring = $state<{ x: number; y: number; ms: number } | null>(null);
  /** A dropped edge waiting for its tree: where it came from and where it ends. */
  let pending = $state<{
    from: string;
    fromHandle: string | null;
    at: XYPosition;
    side: Position;
    screen: XYPosition;
  } | null>(null);
  const dark = document.documentElement.dataset.theme === "dark";

  const byUri = new Map<string, ForestEntry>();
  const byRoute = new Map<string, ForestEntry>();

  const nodeId = (uri: string): string => `tree-${uri}`;
  const edgeId = (from: string, to: string): string => `e-${from}-${to}`;

  /** Whether the saved board has been put back; nothing is saved before, or the empty start would overwrite it. */
  let restored = false;

  const treeNode = (uri: string, entry: ForestEntry, position: XYPosition, width: number, height: number): TreeFlowNode => ({
    id: nodeId(uri),
    type: "tree",
    position,
    width,
    height,
    dragHandle: ".tree-node__bar",
    data: { uri, label: entryLabel(entry), route: entry.route },
  });

  /** The saved board's trees that still exist, and the edges between them. */
  const restore = (board: SavedBoard): void => {
    const restoredNodes = board.nodes.flatMap((n) => {
      const entry = byUri.get(n.uri);
      return entry ? [treeNode(n.uri, entry, { x: n.x, y: n.y }, n.width, n.height)] : [];
    });
    const present = new Set(restoredNodes.map((n) => n.id));
    nodes = restoredNodes;
    edges = board.edges
      .filter((e) => present.has(nodeId(e.source)) && present.has(nodeId(e.target)))
      .map((e) => ({
        id: edgeId(nodeId(e.source), nodeId(e.target)),
        source: nodeId(e.source),
        sourceHandle: e.sourceHandle,
        target: nodeId(e.target),
        targetHandle: e.targetHandle,
      }));
  };

  const treeOf = (id: string): string | null => {
    const node = nodes.find((n) => n.id === id);
    return node?.type === "tree" ? node.data.uri : null;
  };

  const snapshot = (): SavedBoard => ({
    nodes: nodes.flatMap((n) =>
      n.type === "tree"
        ? [{ uri: n.data.uri, x: n.position.x, y: n.position.y, width: n.width ?? n.measured?.width ?? NODE_W, height: n.height ?? n.measured?.height ?? NODE_H }]
        : [],
    ),
    edges: edges.flatMap((e) => {
      const source = treeOf(e.source);
      const target = treeOf(e.target);
      const sourceHandle = SIDE_IDS.find((s) => s === e.sourceHandle);
      const targetHandle = SIDE_IDS.find((s) => s === e.targetHandle);
      return source && target && sourceHandle && targetHandle ? [{ source, target, sourceHandle, targetHandle }] : [];
    }),
    viewport: flow.getViewport(),
  });

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const saveNow = (): void => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (restored) saveBoard(BOARD_KEY, snapshot());
  };
  const saveSoon = (): void => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, SAVE_AFTER);
  };

  // Any change to the nodes or edges (a drag, a resize, a link, a delete) queues a save.
  $effect(() => {
    void nodes;
    void edges;
    saveSoon();
  });

  const placeBeside = (fromId: string): XYPosition | null => {
    const from = flow.getNode(fromId);
    if (!from) return null;
    const siblings = edges.filter((e) => e.source === fromId).length;
    return { x: from.position.x + (from.width ?? NODE_W) + GAP, y: from.position.y + siblings * STEP };
  };

  const placeInView = (): XYPosition => {
    const centre = flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    return { x: centre.x - NODE_W / 2, y: centre.y - NODE_H / 2 };
  };

  /** The top-left corner that puts the node's `side` handle at `at`. */
  const placeWithHandleAt = (at: XYPosition, side: Position): XYPosition => {
    switch (side) {
      case Position.Left:
        return { x: at.x, y: at.y - NODE_H / 2 };
      case Position.Right:
        return { x: at.x - NODE_W, y: at.y - NODE_H / 2 };
      case Position.Top:
        return { x: at.x - NODE_W / 2, y: at.y };
      case Position.Bottom:
        return { x: at.x - NODE_W / 2, y: at.y - NODE_H };
    }
  };

  /** The side of a node at `at` that faces node `from`'s centre. */
  const sideFacing = (from: string, at: XYPosition): Position => {
    const node = flow.getNode(from);
    const cx = (node?.position.x ?? at.x) + (node?.width ?? 0) / 2;
    const cy = (node?.position.y ?? at.y) + (node?.height ?? 0) / 2;
    const dx = at.x - cx;
    const dy = at.y - cy;
    if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? Position.Left : Position.Right;
    return dy > 0 ? Position.Top : Position.Bottom;
  };

  const connect = (from: string, fromHandle: string, to: string, toHandle: string): void => {
    if (from === to || edges.some((e) => e.source === from && e.target === to)) return;
    edges = [...edges, { id: edgeId(from, to), source: from, sourceHandle: fromHandle, target: to, targetHandle: toHandle }];
  };

  interface OpenOptions {
    /** Draw an edge from this node (and handle; default its right side). */
    from?: string;
    fromHandle?: string | null;
    /** Put the new node's `side` handle at this flow point, and leave the view be. */
    at?: { point: XYPosition; side: Position };
  }

  const openTree = (uri: string, opts: OpenOptions = {}): void => {
    const entry = byUri.get(uri);
    if (!entry) return;
    const id = nodeId(uri);
    const { from, at } = opts;
    const isNew = !nodes.some((n) => n.id === id);
    if (isNew) {
      const position =
        (at ? placeWithHandleAt(at.point, at.side) : null) ??
        (from === undefined ? null : placeBeside(from)) ??
        placeInView();
      nodes = [...nodes, treeNode(uri, entry, position, NODE_W, NODE_H)];
    }
    if (from !== undefined) {
      const toSide = at && isNew ? at.side : sideFacing(from, flow.getNode(id)?.position ?? { x: 0, y: 0 });
      connect(from, opts.fromHandle ?? "right", id, at ? toSide : "left");
    }
    if (!at) void flow.fitView({ nodes: [{ id }], duration: 300, maxZoom: 1 });
  };

  setBoard({
    openTree: (uri, from) => {
      openTree(uri, from === undefined ? {} : { from });
    },
    treeAt: (pathname) => byRoute.get(pathname),
    setMoving: (value) => {
      moving = value;
    },
    selectTree: (uri) => {
      selectOnly(nodeId(uri));
    },
  });

  // ---- dropping an edge on empty canvas ------------------------------------

  const dropAnchor = (): void => {
    nodes = nodes.filter((n) => n.id !== ANCHOR_ID);
    edges = edges.filter((e) => e.target !== ANCHOR_ID);
  };

  const cancelPending = (): void => {
    dropAnchor();
    pending = null;
  };

  const attachPending = (uri: string): void => {
    const drop = pending;
    if (!drop) return;
    cancelPending();
    openTree(uri, { from: drop.from, fromHandle: drop.fromHandle, at: { point: drop.at, side: drop.side } });
  };

  let dragFrom: OnConnectStartParams | null = null;

  /** Over a handle the drag would connect, and over a node the next step is
   *  usually to connect to it; only empty canvas opens the palette. */
  const overEmptyCanvas = (x: number, y: number, toHandle: unknown): boolean =>
    !toHandle && !document.elementFromPoint(x, y)?.closest(".svelte-flow__node");

  /** Pin the loose end of an edge from `from` at (x, y) and open the link palette there. */
  const dropAt = (from: string, fromHandle: string | null, x: number, y: number): void => {
    const at = flow.screenToFlowPosition({ x, y });
    const side = sideFacing(from, at);
    nodes = [
      ...nodes,
      {
        id: ANCHOR_ID,
        type: "anchor",
        position: { x: at.x - ANCHOR_SIZE / 2, y: at.y - ANCHOR_SIZE / 2 },
        data: { side },
        draggable: false,
        selectable: false,
        connectable: false,
      },
    ];
    edges = [
      ...edges,
      { id: `e-${from}-${ANCHOR_ID}`, source: from, sourceHandle: fromHandle, target: ANCHOR_ID, targetHandle: "in", animated: true },
    ];
    pending = { from, fromHandle, at, side, screen: { x, y } };
  };

  /** The held edge has paused at (x, y): end the drag there and drop its end. */
  const plop = (x: number, y: number): boolean => {
    const from = dragFrom?.nodeId;
    if (!from || !overEmptyCanvas(x, y, connection.current.toHandle)) return false;
    const fromHandle = dragFrom?.handleId ?? null;
    // xyflow ends a connection drag on the document's mouseup; this ends it
    // where the pointer is, over empty canvas, so it connects nothing.
    document.dispatchEvent(new MouseEvent("mouseup", { clientX: x, clientY: y }));
    dropAt(from, fromHandle, x, y);
    return true;
  };

  /** The dwell watcher of the edge drag under way, if it uses one (delay > 0). */
  let dwell: Dwell | null = null;

  const onPointerMove = (event: PointerEvent): void => {
    dwell?.move(event.clientX, event.clientY);
  };

  const onConnectStart = (_event: MouseEvent | TouchEvent, params: OnConnectStartParams): void => {
    if (pending) cancelPending();
    dragFrom = params;
    moving = true;
    const ms = edgeDropDelay();
    if (ms === 0) return;
    dwell = watchDwell({
      ms,
      tolerance: DWELL_TOLERANCE,
      armAfter: Math.min(RING_AFTER.max, ms * RING_AFTER.share),
      onArm: (x, y, remaining) => {
        ring = { x, y, ms: remaining };
      },
      onDisarm: () => {
        ring = null;
      },
      onDwell: (x, y) => {
        ring = null;
        return plop(x, y);
      },
    });
    window.addEventListener("pointermove", onPointerMove);
  };

  /** Where a mouse or touch drag ended, in viewport px. */
  const endPoint = (event: MouseEvent | TouchEvent): XYPosition | null => {
    if ("changedTouches" in event) {
      const touch = event.changedTouches[0];
      return touch ? { x: touch.clientX, y: touch.clientY } : null;
    }
    return { x: event.clientX, y: event.clientY };
  };

  const onConnectEnd: OnConnectEnd = (event, state) => {
    window.removeEventListener("pointermove", onPointerMove);
    dwell?.stop();
    dwell = null;
    ring = null;
    // With no delay, letting go over empty canvas is the drop.
    const from = dragFrom?.nodeId;
    const point = endPoint(event);
    if (edgeDropDelay() === 0 && from && point && overEmptyCanvas(point.x, point.y, state.toHandle)) {
      dropAt(from, dragFrom?.handleId ?? null, point.x, point.y);
    }
    dragFrom = null;
    moving = false;
  };

  const selectOnly = (id: string): void => {
    nodes = nodes.map((n) => (n.selected === (n.id === id) ? n : { ...n, selected: n.id === id }));
  };

  /**
   * Put the tree's card on the board if it is not there, centred and the only
   * one selected; nothing happens for a tree the forest does not have. A card
   * that is already the selected one is left as it is, so a view that follows
   * another by calling this does not pull the board back each time.
   */
  const showTree = (uri: string): void => {
    if (!byUri.has(uri)) return;
    const id = nodeId(uri);
    if (nodes.some((n) => n.id === id && n.selected === true)) return;
    openTree(uri);
    selectOnly(id);
  };

  /** A tree asked for before the forest's tree list had loaded, shown once it has. */
  let requestedEarly: string | null = null;

  /** `?tree=<address>` (a link from another view of the tree, TASK-1.31.3), or a tree asked for before the list loaded: show it. */
  const showRequested = (): void => {
    const uri = requestedEarly ?? new URLSearchParams(window.location.search).get("tree");
    if (uri !== null) showTree(uri);
  };

  // The dev server's split view puts the board beside a tree's document and keeps the two on one
  // tree (src/dev/source-edit/pane.ts): it asks the board to show a tree with a window event,
  // and is told with another which tree was chosen here.
  onMount(() => {
    const onOpen = (event: Event): void => {
      const uri = (event as CustomEvent<{ tree: string }>).detail.tree;
      if (byUri.size === 0) requestedEarly = uri;
      else showTree(uri);
    };
    window.addEventListener(OPEN_TREE_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_TREE_EVENT, onOpen);
    };
  });

  let announced: string | null = null;
  $effect(() => {
    const chosen = nodes.find((n) => n.type === "tree" && n.selected === true);
    const uri = chosen?.type === "tree" ? chosen.data.uri : null;
    if (uri === null || uri === announced) return;
    announced = uri;
    window.dispatchEvent(new CustomEvent(SELECT_TREE_EVENT, { detail: { tree: uri } }));
  });

  // ---- the tree list ---------------------------------------------------------

  onMount(() => {
    // The page lives at <base>/flow/, the tree list one level up.
    fetch(new URL("../forest.json", window.location.href))
      .then(async (res) => {
        if (!res.ok) throw new Error(`forest.json: HTTP ${String(res.status)}`);
        return (await res.json()) as ForestEntry[];
      })
      .then((list) => {
        for (const entry of list) {
          byUri.set(entry.uri, entry);
          byRoute.set(entry.route, entry);
        }
        entries = list;
        if (saved) restore(saved);
        restored = true;
        if (palette) palette.data = treeActions(list, (uri) => { openTree(uri); });
        showRequested();
      })
      .catch((error: unknown) => {
        loadError = error instanceof Error ? error.message : String(error);
      });
  });

  const startMove = (): void => {
    moving = true;
  };
  const endMove = (): void => {
    moving = false;
    saveSoon();
  };

  // A reload or close can come before the debounce: write then.
  onMount(() => {
    const flush = (): void => {
      if (saveTimer !== undefined) saveNow();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
    };
  });
</script>

<div class="flow-page" class:moving>
  <SvelteFlow
    bind:nodes
    bind:edges
    {nodeTypes}
    {initialViewport}
    connectionMode={ConnectionMode.Loose}
    deleteKey={["Delete", "Backspace"]}
    minZoom={0.1}
    onmovestart={startMove}
    onmoveend={endMove}
    onnodedragstart={startMove}
    onnodedrag={snap.onnodedrag}
    onnodedragstop={(event) => {
      snap.onnodedragstop(event);
      endMove();
    }}
    onconnectstart={onConnectStart}
    onconnectend={onConnectEnd}
  >
    <Background />
    <SnapGuides guides={snap.guides} />
    <Controls />
    <MiniMap />
    <Panel position="top-left">
      <Toolbar onadd={() => palette?.open()} />
    </Panel>
    {#if loadError !== null}
      <Panel position="top-center">
        <p class="notice" role="alert">Could not load the tree list ({loadError})</p>
      </Panel>
    {:else if nodes.length === 0}
      <Panel position="bottom-center">
        <p class="notice">Ctrl K to add a tree</p>
      </Panel>
    {/if}
  </SvelteFlow>
  {#if ring}
    <div class="dwell-ring" style:--x={`${String(ring.x)}px`} style:--y={`${String(ring.y)}px`} style:--dwell={`${String(ring.ms)}ms`}></div>
  {/if}
  {#if pending}
    <LinkPalette x={pending.screen.x} y={pending.screen.y} actions={treeActions(entries, attachPending)} oncancel={cancelPending} />
  {/if}
  <ninja-keys bind:this={palette} class:dark placeholder="Add a tree: type its title or ID" noAutoLoadMdIcons
  ></ninja-keys>
</div>

<style>
  /*
   * xyflow's own theme variables, bound to the notes-site colour tokens in this
   * one place. The site flips those tokens under :root[data-theme], so the board
   * follows light/dark without xyflow's own `dark` class.
   */
  .flow-page {
    /* Fixed to the viewport, so the site's body margins cannot make it scroll. */
    position: fixed;
    inset: 0;

    --xy-background-color: var(--bg-color);
    --xy-background-pattern-dots-color: var(--hr-color);
    --xy-node-background-color: var(--bg-color);
    --xy-node-color: var(--text-color);
    --xy-node-border: var(--border-hairline);
    --xy-node-border-radius: var(--radius-md);
    --xy-node-boxshadow-selected: 0 0 0 1px var(--link-color);
    --xy-handle-background-color: var(--muted-color);
    --xy-handle-border-color: var(--bg-color);
    --xy-edge-stroke: var(--muted-color);
    --xy-edge-stroke-selected: var(--link-color);
    --xy-connectionline-stroke: var(--link-color);
    --xy-controls-button-background-color: var(--bg-color);
    --xy-controls-button-background-color-hover: var(--surface-hover);
    --xy-controls-button-color: var(--text-color);
    --xy-controls-button-border-color: var(--code-border-color);
    --xy-controls-box-shadow: var(--shadow-popover);
    --xy-minimap-background-color: var(--bg-color);
    --xy-minimap-node-background-color: var(--hr-color);
    --xy-minimap-mask-background-color: var(--surface-color);
    --xy-selection-background-color: var(--affordance-hover);
    --xy-selection-border: 1px dotted var(--link-color);
    --xy-attribution-background-color: transparent;
    --xy-resize-background-color: var(--link-color);
    --snap-guide-color: var(--link-color);
  }

  /* While anything moves, iframes must not take the pointer (see `moving`). */
  .flow-page.moving :global(iframe) {
    pointer-events: none;
  }

  /*
   * Larger hit areas for xyflow's handles and resize controls, which draw at
   * 6px (connection dots), 5px (resize corners) and 1px (resize edges). Each
   * keeps its look; an invisible ::before takes the pointer around it: 24px
   * squares for dots and corners (the WCAG 2.2 target size), a 12px band along
   * an edge. They stack edge < corner < dot, so a dot wins where it sits on a
   * resize edge, and all sit above the node's page (the iframe), which would
   * otherwise take the inner half of each.
   */
  .flow-page {
    --hit-target: 24px;
    --hit-band: 12px;
  }

  .flow-page :global(:is(.svelte-flow__handle, .svelte-flow__resize-control.handle)::before) {
    content: "";
    position: absolute;
    inset-block-start: 50%;
    inset-inline-start: 50%;
    inline-size: var(--hit-target);
    block-size: var(--hit-target);
    translate: -50% -50%;
  }

  .flow-page :global(.svelte-flow__resize-control.line::before) {
    content: "";
    position: absolute;
    inset: 0;
  }

  .flow-page :global(:is(.svelte-flow__resize-control.line.left, .svelte-flow__resize-control.line.right)::before) {
    inset-inline: calc(var(--hit-band) / -2);
  }

  .flow-page :global(:is(.svelte-flow__resize-control.line.top, .svelte-flow__resize-control.line.bottom)::before) {
    inset-block: calc(var(--hit-band) / -2);
  }

  .flow-page :global(.svelte-flow__resize-control.line) {
    z-index: 1;
  }

  .flow-page :global(.svelte-flow__resize-control.handle) {
    z-index: 2;
  }

  .flow-page :global(.svelte-flow__node .svelte-flow__handle) {
    z-index: 3;
  }

  /* xyflow sets the attribution at 10px; 12px is the floor for anything read. */
  .flow-page :global(.svelte-flow__attribution) {
    font-size: 0.75rem;
  }

  /* Grows to full size over the dwell, so a held edge shows it is about to drop. */
  .dwell-ring {
    position: fixed;
    inset-inline-start: calc(var(--x) - 12px);
    inset-block-start: calc(var(--y) - 12px);
    inline-size: 24px;
    block-size: 24px;
    border: 2px solid var(--link-color);
    border-radius: 50%;
    pointer-events: none;
    animation: dwell-grow var(--dwell) linear both;
  }

  @keyframes dwell-grow {
    from {
      opacity: 0.2;
      scale: 0.3;
    }

    to {
      opacity: 1;
      scale: 1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .dwell-ring {
      animation: none;
    }
  }

  .notice {
    margin: 0;
    padding: 6px 10px;
    font-size: 0.8125rem;
    color: var(--muted-color);
    background: var(--bg-color);
    border: var(--border-hairline);
    border-radius: var(--radius-control);
  }
</style>
