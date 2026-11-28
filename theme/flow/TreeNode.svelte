<script lang="ts">
  import { ExternalLink, X } from "@lucide/svelte";
  import { Handle, NodeResizer, Position, useSvelteFlow, type NodeProps } from "@xyflow/svelte";
  import { getBoard, type TreeFlowNode } from "./board";

  const { id, data, selected }: NodeProps<TreeFlowNode> = $props();
  const board = getBoard();
  const flow = useSvelteFlow();

  /** One handle per side; every handle is a source, and the board connects in
   *  loose mode, so an edge can join any side of one node to any side of another. */
  const SIDES = [
    ["top", Position.Top],
    ["right", Position.Right],
    ["bottom", Position.Bottom],
    ["left", Position.Left],
  ] as const;

  /**
   * Links inside the page: another tree opens as a node beside this one, an
   * anchor within the page scrolls as usual, anything else opens in a new tab,
   * so the node never navigates away from its tree.
   */
  const routeClick = (frame: HTMLIFrameElement, event: MouseEvent): void => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    // The target belongs to the iframe's realm, so `instanceof Element` (this
    // window's Element) is false for it; test for the method instead.
    const target = event.target;
    const link = target && "closest" in target ? (target as Element).closest("a[href]") : null;
    const here = frame.contentWindow?.location;
    if (!link || !here) return;
    const url = new URL(link.getAttribute("href") ?? "", here.href);
    if (url.origin === here.origin && url.pathname === here.pathname && url.hash) return;
    event.preventDefault();
    const tree = url.origin === window.location.origin ? board.treeAt(url.pathname) : undefined;
    if (tree) board.openTree(tree.uri, id);
    else window.open(url, "_blank", "noopener");
  };

  const onload = (event: Event): void => {
    const frame = event.currentTarget;
    if (!(frame instanceof HTMLIFrameElement)) return;
    frame.contentDocument?.addEventListener("click", (e) => {
      routeClick(frame, e);
    });
  };

  const close = (): void => {
    void flow.deleteElements({ nodes: [{ id }] });
  };
</script>

<NodeResizer
  isVisible={selected}
  minWidth={280}
  minHeight={160}
  onResizeStart={() => {
    board.setMoving(true);
  }}
  onResizeEnd={() => {
    board.setMoving(false);
  }}
/>
{#each SIDES as [side, position] (side)}
  <Handle id={side} type="source" {position} />
{/each}

<div class="tree-node" class:selected>
  <div class="tree-node__bar">
    <span class="tree-node__title" title={data.label}>{data.label}</span>
    <a class="tree-node__action nodrag" href={data.route} target="_blank" rel="noopener" aria-label="Open the page" title="Open the page">
      <ExternalLink size={14} aria-hidden="true" />
    </a>
    <button class="tree-node__action nodrag" type="button" onclick={close} aria-label="Remove from board" title="Remove from board">
      <X size={14} aria-hidden="true" />
    </button>
  </div>
  <!-- nodrag/nowheel: inside the page, the pointer scrolls and selects text
       rather than moving or zooming the board. -->
  <iframe class="tree-node__page nodrag nowheel" src={`${data.route}?embed`} title={data.label} {onload}></iframe>
</div>

<style>
  .tree-node {
    display: flex;
    flex-direction: column;
    inline-size: 100%;
    block-size: 100%;
    overflow: hidden;
    color: var(--text-color);
    background: var(--bg-color);
    border: var(--border-hairline);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-card);
  }

  .tree-node.selected {
    border-color: var(--link-color);
  }

  /* The drag handle (the node's `dragHandle`); the page below it takes the pointer. */
  .tree-node__bar {
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    padding-block: 4px;
    padding-inline: 10px 4px;
    font-size: 0.8125rem;
    font-weight: 500;
    background: var(--surface-color);
    border-block-end: var(--border-hairline);
    cursor: grab;
  }

  .tree-node__title {
    flex: 1;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tree-node__action {
    display: grid;
    place-items: center;
    flex: none;
    inline-size: 24px;
    block-size: 24px;
    padding: 0;
    color: var(--muted-color);
    background: transparent;
    border: 0;
    border-radius: var(--radius-md);
    cursor: pointer;
  }

  .tree-node__action:hover,
  .tree-node__action:focus-visible {
    color: var(--text-color);
    background: var(--surface-hover);
  }

  /* The page scrolls inside the iframe, both ways, as a page does. */
  .tree-node__page {
    flex: 1;
    min-block-size: 0;
    inline-size: 100%;
    border: 0;
    background: var(--bg-color);
  }
</style>
