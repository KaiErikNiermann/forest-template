<script lang="ts">
  import { ExternalLink, X } from "@lucide/svelte";
  import { Handle, NodeResizer, Position, useSvelteFlow, type NodeProps } from "@xyflow/svelte";
  import { onMount } from "svelte";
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
    if (scrollTop > 0) frame.contentWindow?.scrollTo(0, scrollTop);
    frame.contentDocument?.addEventListener("click", (e) => {
      // A click in a node's page chooses the node, as one on its bar does.
      board.selectTree(data.uri);
      routeClick(frame, e);
    });
  };

  /**
   * A page far off screen is not kept alive: once its node has been outside
   * the viewport (plus `NEAR`) for this long (ms), its iframe is removed, and
   * the page loads again, at the scroll position it had, when the node comes
   * back. The wait stops a pan that grazes the edge from reloading the page;
   * the placeholder holds the node's size meanwhile, so nothing around it moves.
   */
  const UNLOAD_AFTER = 1500;
  /** The page loads this far (px) before the node is in view, so a pan rarely shows the placeholder. */
  const NEAR = 200;

  let node = $state<HTMLElement>();
  let frame = $state<HTMLIFrameElement>();
  let live = $state(true);
  let scrollTop = 0;
  let unloadTimer: ReturnType<typeof setTimeout> | undefined;

  const unload = (): void => {
    // Same-origin, so the page's scroll position can be read; a failed read keeps the top.
    try {
      scrollTop = frame?.contentWindow?.scrollY ?? 0;
    } catch {
      scrollTop = 0;
    }
    live = false;
  };

  const track = (inView: boolean): void => {
    clearTimeout(unloadTimer);
    unloadTimer = undefined;
    if (inView) live = true;
    else if (live) unloadTimer = setTimeout(unload, UNLOAD_AFTER);
  };

  onMount(() => {
    if (!node) return;
    const observer = new IntersectionObserver(
      (records) => {
        const last = records.at(-1);
        if (last) track(last.isIntersecting);
      },
      { rootMargin: `${String(NEAR)}px` },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      clearTimeout(unloadTimer);
    };
  });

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

<div class="tree-node" class:selected bind:this={node} data-page={live ? "loaded" : "unloaded"}>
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
  {#if live}
    <iframe class="tree-node__page nodrag nowheel" src={`${data.route}?embed`} title={data.label} bind:this={frame} {onload}></iframe>
  {:else}
    <div class="tree-node__page tree-node__page--unloaded" aria-hidden="true"></div>
  {/if}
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

  /* Stands in for an unloaded page: same box, so the node keeps its size. */
  .tree-node__page--unloaded {
    background: var(--surface-color);
  }
</style>
