<!--
  Draws the guides from `useNodeSnap` on the Svelte Flow canvas, in flow
  coordinates (a ViewportPortal), so they pan and zoom with the nodes. Lines
  stay one screen pixel wide at any zoom; each aligned point gets a small cross,
  as in Excalidraw; centre guides are dashed.

  Colour: set `--snap-guide-color` on any ancestor (default a magenta that reads
  on light and dark canvases).
-->
<script lang="ts">
  import { useSvelteFlowStore, ViewportPortal } from "@xyflow/svelte";
  import type { Guide, Vec } from "../core/index.js";

  interface Props {
    guides: readonly Guide[];
  }
  const { guides }: Props = $props();
  // Derived, so it follows the store a <SvelteFlowProvider> swaps in (see node-snap.svelte.ts).
  const store = $derived(useSvelteFlowStore());

  /** Half the cross size and the dash pattern, in screen px. */
  const CROSS = 3;
  const DASH = [4, 3] as const;

  const zoom = $derived(store.viewport.zoom);
  const ends = (g: Guide): readonly [Vec, Vec] | null => {
    const first = g.points[0];
    const last = g.points.at(-1);
    return first && last ? [first, last] : null;
  };
</script>

<ViewportPortal target="front">
  <svg class="snap-guides" aria-hidden="true">
    {#each guides as guide (`${guide.axis}:${String(guide.at)}:${guide.role}`)}
      {@const line = ends(guide)}
      {#if line}
        <line
          x1={line[0].x}
          y1={line[0].y}
          x2={line[1].x}
          y2={line[1].y}
          stroke-dasharray={guide.role === "center" ? DASH.map((d) => d / zoom).join(" ") : undefined}
        />
      {/if}
      {#each guide.points as p (`${String(p.x)},${String(p.y)}`)}
        {@const r = CROSS / zoom}
        <path d={`M${String(p.x - r)} ${String(p.y - r)}L${String(p.x + r)} ${String(p.y + r)}M${String(p.x - r)} ${String(p.y + r)}L${String(p.x + r)} ${String(p.y - r)}`} />
      {/each}
    {/each}
  </svg>
</ViewportPortal>

<style>
  .snap-guides {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 0;
    inline-size: 1px;
    block-size: 1px;
    overflow: visible;
    pointer-events: none;
    fill: none;
    stroke: var(--snap-guide-color, #e0447c);
    stroke-width: 1px;
  }

  .snap-guides :is(line, path) {
    vector-effect: non-scaling-stroke;
  }
</style>
