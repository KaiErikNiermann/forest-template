<script lang="ts">
  import { ArrowLeft, Plus } from "@lucide/svelte";

  interface Props {
    /** Open the tree palette. */
    onadd: () => void;
  }
  const { onadd }: Props = $props();
</script>

<div class="toolbar" role="group" aria-label="Board">
  <a class="control" href="../index/" aria-label="Back to notes" title="Back to notes">
    <ArrowLeft size={16} aria-hidden="true" />
  </a>
  <button class="control" type="button" onclick={onadd} aria-label="Add a tree" title="Add a tree (Ctrl K)">
    <Plus size={16} aria-hidden="true" />
  </button>
</div>

<style>
  .toolbar {
    display: flex;
    gap: 4px;
    padding: 4px;
    background: var(--bg-color);
    border: var(--border-hairline);
    border-radius: var(--radius-control);
    box-shadow: var(--shadow-popover);
  }

  .control {
    display: grid;
    place-items: center;
    flex: none;
    inline-size: 32px;
    block-size: 32px;
    padding: 0;
    color: var(--text-color);
    background: transparent;
    border: 0;
    border-radius: var(--radius-md);
    cursor: pointer;
  }

  .control:hover,
  .control:focus-visible {
    background: var(--surface-hover);
  }
</style>
