<script lang="ts">
  import { SvelteFlowProvider } from "@xyflow/svelte";
  import View from "./View.svelte";
</script>

<!-- The provider sits above View so View itself can call useSvelteFlow(). -->
<SvelteFlowProvider>
  <View />
</SvelteFlowProvider>
