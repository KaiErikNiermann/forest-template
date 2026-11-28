<script lang="ts">
  import { Handle, Position, type NodeProps } from "@xyflow/svelte";
  import type { CardNode } from "./layout";

  const { data, selected }: NodeProps<CardNode> = $props();
  const view = $derived(data.view);

  /** A node that is not a command (text, math, a bare group) shows its source. */
  const isSource = $derived(view.kind.startsWith("#") && view.role !== "root");
  /** A command reads as `\kind`; the root as the tree. */
  const label = $derived.by(() => {
    if (view.role === "root") return "tree";
    return isSource ? view.excerpt.replaceAll(/\s+/g, " ").trim() : `\\${view.kind}`;
  });
  const opaque = $derived(view.contains === null && view.role !== "fixture");
</script>

<div
  class="card"
  data-role={view.role}
  data-selected={selected}
  title={`${view.kind} · ${view.role}${view.movable ? "" : " · fixed"}${opaque ? " · opaque" : ""}`}
>
  <Handle type="target" position={Position.Left} isConnectable={false} />
  <span class="label" class:source={isSource}>{label}</span>
  {#if data.hiddenInline > 0}<span class="count">+{data.hiddenInline}</span>{/if}
  <span class="role">{view.role}</span>
  <Handle type="source" position={Position.Right} isConnectable={false} />
</div>

<style>
  .card {
    --role-color: var(--muted-color);
    display: grid;
    grid-template-columns: minmax(0, 1fr) max-content max-content;
    align-items: center;
    gap: 6px;
    box-sizing: border-box;
    inline-size: 208px;
    block-size: 30px;
    padding-inline: 8px 6px;
    font-family: var(--body-font-stack);
    font-size: 0.8125rem;
    color: var(--text-color);
    background: color-mix(in oklab, var(--role-color) 10%, var(--surface-color));
    border: 1px solid color-mix(in oklab, var(--role-color) 35%, transparent);
    border-radius: var(--radius-md);
    cursor: pointer;
  }

  .card[data-role="root"] { --role-color: var(--text-color); }
  .card[data-role="block"] { --role-color: var(--link-color); }
  .card[data-role="item"] { --role-color: var(--success-color); }
  .card[data-role="fixture"] { --role-color: var(--taxon-color); }
  .card[data-role="inline"] { --role-color: var(--muted-color); }

  .card[data-selected="true"] {
    border-color: var(--link-color);
    box-shadow: 0 0 0 1px var(--link-color);
  }

  /* Truncated, so not trimmed (a trim with a clip cuts descenders). */
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--code-font-stack);
    font-size: 0.75rem;
  }

  .label.source {
    font-family: var(--body-font-stack);
    font-size: 0.75rem;
    color: var(--muted-color);
  }

  .count,
  .role {
    flex: none;
    font-size: 0.6875rem;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: var(--muted-color);
  }

  .role {
    padding: 3px 5px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: color-mix(in oklab, var(--role-color) 70%, var(--text-color));
    background: color-mix(in oklab, var(--role-color) 14%, transparent);
    border-radius: var(--radius-pill);
  }

  @supports (text-box: trim-both cap alphabetic) {
    .role,
    .count {
      text-box: trim-both cap alphabetic;
    }
  }
</style>
