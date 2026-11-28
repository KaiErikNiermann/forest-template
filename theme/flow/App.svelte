<script lang="ts">
  import { SvelteFlowProvider } from "@xyflow/svelte";
  import Board from "./Board.svelte";
</script>

<!-- The provider sits above Board so Board itself can call useSvelteFlow(). -->
<SvelteFlowProvider>
  <Board />
</SvelteFlowProvider>
