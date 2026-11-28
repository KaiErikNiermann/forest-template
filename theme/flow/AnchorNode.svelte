<script lang="ts">
  import { Handle, type NodeProps } from "@xyflow/svelte";
  import type { AnchorFlowNode } from "./board";

  // The loose end of an edge dropped on empty canvas, held while the link
  // palette asks which tree to attach. Its one handle faces the edge's source.
  const { data }: NodeProps<AnchorFlowNode> = $props();
</script>

<div class="anchor"></div>
<Handle id="in" type="target" position={data.side} isConnectable={false} />

<style>
  .anchor {
    inline-size: 10px;
    block-size: 10px;
    background: var(--link-color);
    border: 2px solid var(--bg-color);
    border-radius: 50%;
  }

  /* The edge ends on the dot itself, not on a visible handle. */
  :global(.svelte-flow__node-anchor .svelte-flow__handle) {
    opacity: 0;
  }
</style>
