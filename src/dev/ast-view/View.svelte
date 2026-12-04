<script lang="ts">
  import { CONTENT_SWAPPED } from "../events";
  import { Check, LoaderCircle, X } from "@lucide/svelte";
  import { Background, Controls, SvelteFlow, useSvelteFlow, type Edge, type NodeTargetEventWithPointer, type NodeTypes } from "@xyflow/svelte";
  import { untrack } from "svelte";
  import type { ViewFile, ViewNode } from "../../build/prose/view";
  import AstCard from "./AstCard.svelte";
  import { CARD_HEIGHT, CARD_WIDTH, dropPlace, layout, nodeForBytes, pathTo, type CardNode } from "./layout";
  import { elementFor, mark, spanAt } from "../split/page-sync";
  import { onShellKey } from "../split/shell-key";
  import Split, { type PaneName } from "../split/Split.svelte";
  import { formatRange, parseRange, viewUrl, type Place } from "../view-switch";

  const params = new URLSearchParams(location.search);
  const tree = params.get("tree") ?? "";
  /** The bytes the address asks to start on (a switch from another view, TASK-1.31.3), until they have been selected. */
  let startAt = parseRange(params.get("at"));
  const flow = useSvelteFlow();
  const nodeTypes: NodeTypes = { card: AstCard };

  let file = $state.raw<ViewFile | null>(null);
  let problem = $state<string | null>(null);
  let showInline = $state(false);
  let selectedId = $state<string | null>(null);
  let frame = $state<HTMLIFrameElement>();
  /** The last edit's state: a glyph in the bar, and the reason when it failed. */
  let status = $state<"idle" | "working" | "done" | "failed">("idle");
  let failure = $state<string | null>(null);
  /** Bumped to put dragged cards back where the layout says. */
  let resets = $state(0);
  let doneTimer: ReturnType<typeof setTimeout> | undefined;

  const drawn = $derived(file === null ? { nodes: [], edges: [] } : layout(file.root, showInline));
  let nodes = $state.raw<CardNode[]>([]);
  let edges = $state.raw<Edge[]>([]);
  $effect(() => {
    void resets;
    nodes = drawn.nodes.map((n) => ({ ...n, selected: n.id === shownId(selectedId) }));
    edges = drawn.edges;
  });

  const find = (id: string | null): ViewNode | null => {
    if (file === null || id === null) return null;
    let node: ViewNode | undefined = file.root;
    for (const step of pathTo(id).slice(1)) node = node?.children.find((c) => c.id === step);
    return node ?? null;
  };
  const selected = $derived(find(selectedId));

  /** The drawn card for `id`: itself, or its nearest drawn ancestor when inline nodes are hidden. */
  function shownId(id: string | null): string | null {
    if (id === null) return null;
    const ids = new Set(drawn.nodes.map((n) => n.id));
    return [...pathTo(id)].reverse().find((step) => ids.has(step)) ?? null;
  }

  const center = (id: string | null): void => {
    const card = drawn.nodes.find((n) => n.id === shownId(id));
    if (card === undefined) return;
    void flow.setCenter(card.position.x + CARD_WIDTH / 2, card.position.y + CARD_HEIGHT / 2, { zoom: Math.max(flow.getZoom(), 0.8), duration: 250 });
  };

  const markInPage = (node: ViewNode | null): void => {
    const doc = frame?.contentDocument;
    if (doc === null || doc === undefined || file === null) return;
    mark(doc, node === null ? null : elementFor(doc, file.file, node.bytes.start, node.bytes.end));
  };

  /** The address names the selected node's bytes, so a reload or a switch to another view keeps the place. */
  const keepPlace = (node: ViewNode | null): void => {
    const next = new URL(location.href);
    if (node === null || node.id === file?.root.id) next.searchParams.delete("at");
    else next.searchParams.set("at", formatRange(node.bytes));
    history.replaceState(history.state, "", next);
  };

  const select = (id: string, from: "graph" | "page"): void => {
    selectedId = id;
    keepPlace(find(id));
    markInPage(find(id));
    if (from === "page") center(id);
  };

  /** A click in the page selects the node behind it; Ctrl or Cmd click acts as usual. */
  const onPageClick = (event: MouseEvent): void => {
    if (event.ctrlKey || event.metaKey || file === null) return;
    const span = spanAt(event.target, file.file);
    if (span === null) return;
    event.preventDefault();
    event.stopPropagation();
    const node = nodeForBytes(file.root, span.start, span.end);
    if (node !== null) select(node.id, "page");
  };

  // The page may finish loading before a load handler is attached, so attach
  // now if it already has, and again on every load (a reload is a new window).
  $effect(() => {
    const current = frame;
    // Unset before it mounts, and null once Svelte unbinds it (the view is leaving).
    if (current === undefined || current === null) return;
    // A rebuild reloads the page or swaps its content in place (live-update.ts):
    // either way the source may have changed under the view, and the marks are gone.
    const refresh = (): void => {
      markInPage(untrack(() => selected));
      if (untrack(() => file) !== null) void load(false);
    };
    const attach = (): void => {
      current.contentWindow?.addEventListener("click", onPageClick, true);
      current.contentWindow?.addEventListener(CONTENT_SWAPPED, refresh);
      refresh();
    };
    if (current.contentDocument?.readyState === "complete" && current.contentDocument.URL !== "about:blank") attach();
    current.addEventListener("load", attach);
    return () => current.removeEventListener("load", attach);
  });

  const load = async (fit = true): Promise<void> => {
    try {
      const response = await fetch(`/__dev/ast.json?tree=${encodeURIComponent(tree)}`, {
        headers: { "X-Forester-Dev-Token": window.__devToken },
      });
      if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
      file = (await response.json()) as ViewFile;
      if (!fit) return;
      requestAnimationFrame(() => {
        const top = [file?.root.id ?? "r", ...(file?.root.children.map((c) => c.id) ?? [])].map((id) => ({ id }));
        void flow.fitView({ nodes: top, maxZoom: 1, minZoom: 0.4, padding: 0.05 });
        const wanted = startAt;
        startAt = null;
        const node = wanted === null || file === null ? null : nodeForBytes(file.root, wanted.start, wanted.end);
        if (node !== null) select(node.id, "page");
      });
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
  };

  $effect(() => { if (tree !== "") void load(); });

  const settle = (next: "done" | "failed", reason: string | null = null): void => {
    clearTimeout(doneTimer);
    status = next;
    failure = reason;
    if (next === "done") doneTimer = setTimeout(() => { status = "idle"; }, 1500);
  };

  /** Ask the dev server to move `id` to `targetId[index]`; it answers with the new view, or why not. */
  const requestMove = async (id: string, targetId: string, index: number): Promise<void> => {
    if (file === null) return;
    status = "working";
    try {
      const response = await fetch(`/__dev/ast-move?tree=${encodeURIComponent(tree)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forester-Dev-Token": window.__devToken },
        body: JSON.stringify({ digest: file.digest, id, targetId, index }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await response.json()) as { view?: ViewFile; reason?: string };
      if (body.view !== undefined) file = body.view;
      if (response.ok) settle("done");
      else settle("failed", body.reason ?? `${response.status}`);
    } catch (error) {
      settle("failed", error instanceof Error ? error.message : String(error));
    } finally {
      resets += 1;
    }
  };

  /** A card let go over another card moves there; anywhere else it goes back. */
  const onDragStop: NodeTargetEventWithPointer<MouseEvent | TouchEvent, CardNode> = ({ targetNode }) => {
    if (targetNode === null) return;
    const centreY = targetNode.position.y + CARD_HEIGHT / 2;
    // The card overlapping it whose row is nearest, never the dragged card or its own subtree.
    let over: CardNode | undefined;
    for (const n of flow.getIntersectingNodes(targetNode)) {
      if (n.type !== "card" || n.id === targetNode.id || n.id.startsWith(`${targetNode.id}.`)) continue;
      const card = n as CardNode;
      if (over === undefined || Math.abs(card.position.y - targetNode.position.y) < Math.abs(over.position.y - targetNode.position.y)) over = card;
    }
    const place = over === undefined ? null : dropPlace(over, centreY);
    if (place === null) { resets += 1; return; }
    void requestMove(targetNode.id, place.targetId, place.index);
  };

  /** The place the view is at: the tree, and the selected node's bytes (none for the whole tree). */
  const placeNow = (): Place => ({ tree, at: selected === null || selected.id === file?.root.id ? null : selected.bytes });

  const onKeydown = (event: KeyboardEvent): void => {
    onShellKey(event, tree === "" ? null : placeNow(), "ast", window.__devSite);
  };

  /** Closing the second pane leaves the document alone, at the selected block. */
  const closeSplit = (): void => {
    if (tree !== "") location.assign(viewUrl("document", placeNow(), window.__devSite));
  };

  let activePane = $state<PaneName>("first");

  const contains = (node: ViewNode): string => (node.contains === null ? "nothing (moved whole)" : node.contains.join(", ") || "—");
</script>

<svelte:window onkeydown={onKeydown} />

<div class="ast-view">
  <div class="top">
  <header class="bar">
    <form class="tree-form" method="get">
      <label class="field">
        <span class="field-label">Tree</span>
        <input name="tree" value={tree} spellcheck="false" autocomplete="off" />
      </label>
    </form>
    <label class="toggle"><input type="checkbox" bind:checked={showInline} /> Inline nodes</label>
    <ul class="legend" aria-label="Roles">
      {#each ["block", "item", "inline", "fixture"] as role (role)}
        <li data-role={role}><span class="swatch"></span>{role}</li>
      {/each}
    </ul>
    <span class="status" data-status={status} role="status" aria-live="polite">
      {#if status === "working"}<LoaderCircle size={16} aria-label="Moving" />
      {:else if status === "done"}<Check size={16} aria-label="Moved" />
      {:else if status === "failed"}<X size={16} aria-label="Not moved" />{/if}
    </span>
    <span class="hint">Drag a card onto another to move it; click the page to find a node.</span>
  </header>
  {#if failure !== null}
    <div class="failure" role="alert">
      <span>Not moved: {failure}</span>
      <button type="button" class="dismiss" aria-label="Dismiss" title="Dismiss" onclick={() => { failure = null; status = "idle"; }}><X size={14} /></button>
    </div>
  {/if}
  </div>

  {#if tree === ""}
    <p class="state">Name a tree above, e.g. <code>0001</code>.</p>
  {:else if problem !== null}
    <p class="state error" role="alert">Could not load {tree}: {problem}</p>
  {:else}
    <Split storageKey="ast" firstLabel="Document" secondLabel="Syntax tree" onclose={closeSplit} bind:active={activePane}>
      {#snippet first()}
        <iframe bind:this={frame} title={`Tree ${tree}`} src={`/${window.__devSite}/${tree}/`}></iframe>
      {/snippet}
      {#snippet second()}
        <div class="graph">
          <div class="canvas">
            <SvelteFlow
              bind:nodes
              bind:edges
              {nodeTypes}
              nodesConnectable={false}
              minZoom={0.1}
              onnodeclick={({ node }) => select(node.id, "graph")}
              onnodedragstop={onDragStop}
            >
              <Background gap={24} />
              <Controls showLock={false} />
            </SvelteFlow>
          </div>
          <div class="inspector">
            {#if selected === null}
              <p class="state">Select a node in the graph or the page.</p>
            {:else}
              <dl class="facts">
                <dt>Kind</dt><dd><code>{selected.kind}</code></dd>
                <dt>Role</dt><dd>{selected.role}{selected.movable ? "" : " (fixed where written)"}</dd>
                <dt>Holds</dt><dd>{contains(selected)}</dd>
                <dt>Bytes</dt><dd class="num">{file?.file}:{selected.bytes.start}-{selected.bytes.end}</dd>
              </dl>
              <pre class="excerpt">{selected.excerpt}</pre>
            {/if}
          </div>
        </div>
      {/snippet}
    </Split>
  {/if}
</div>

<style>
  :global(body) {
    margin: 0;
  }

  .ast-view {
    display: grid;
    /* The header block (bar and any error), then the panes. */
    grid-template-rows: auto minmax(0, 1fr);
    block-size: 100dvh;
    font-family: var(--body-font-stack);
    font-size: 0.8125rem;
    color: var(--text-color);
    background: var(--bg-color);
  }

  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    padding: 6px 12px;
    border-block-end: var(--border-hairline);
  }

  .tree-form,
  .field,
  .toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }

  .field-label {
    font-size: 0.6875rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted-color);
  }

  .field input {
    box-sizing: border-box;
    inline-size: 9rem;
    block-size: 28px;
    padding-inline: 8px;
    font-family: var(--code-font-stack);
    font-size: 0.75rem;
    color: inherit;
    background: var(--surface-color);
    border: var(--control-border);
    border-radius: var(--radius-control);
    font-variant-ligatures: none;
  }

  .legend {
    display: flex;
    gap: 12px;
    padding: 0;
    margin: 0;
    list-style: none;
    font-size: 0.75rem;
    color: var(--muted-color);
  }

  .legend li {
    --role-color: var(--muted-color);
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .legend [data-role="block"] { --role-color: var(--link-color); }
  .legend [data-role="item"] { --role-color: var(--success-color); }
  .legend [data-role="fixture"] { --role-color: var(--taxon-color); }

  .swatch {
    flex: none;
    inline-size: 10px;
    block-size: 10px;
    background: color-mix(in oklab, var(--role-color) 30%, var(--surface-color));
    border: 1px solid color-mix(in oklab, var(--role-color) 60%, transparent);
    /* Round, so a swatch never reads as a checkbox beside the real one. */
    border-radius: var(--radius-pill);
  }

  .hint {
    margin-inline-start: auto;
    font-size: 0.75rem;
    color: var(--muted-color);
  }

  .status {
    display: grid;
    place-items: center;
    flex: none;
    inline-size: 16px;
    block-size: 16px;
    color: var(--muted-color);
  }

  .status[data-status="done"] { color: var(--success-color); }
  .status[data-status="failed"] { color: var(--danger-color); }

  .status[data-status="working"] :global(svg) {
    animation: spin 0.9s linear infinite;
  }

  @media (prefers-reduced-motion: reduce) {
    .status[data-status="working"] :global(svg) { animation-duration: 3s; }
  }

  @keyframes spin {
    to { rotate: 1turn; }
  }

  .failure {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 12px;
    color: var(--danger-color);
    background: color-mix(in oklab, var(--danger-color) 10%, var(--bg-color));
    border-block-end: var(--border-hairline);
  }

  .dismiss {
    display: grid;
    place-items: center;
    flex: none;
    inline-size: 24px;
    block-size: 24px;
    margin-inline-start: auto;
    padding: 0;
    color: inherit;
    background: transparent;
    border: 0;
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .dismiss:hover { background: var(--surface-hover); }

  iframe {
    inline-size: 100%;
    block-size: 100%;
    border: 0;
  }

  .graph {
    display: grid;
    grid-template-rows: minmax(0, 1fr) minmax(0, 11rem);
    min-block-size: 0;
  }

  .canvas {
    min-block-size: 0;
  }

  .inspector {
    overflow: auto;
    padding: 8px 12px;
    border-block-start: var(--border-hairline);
  }

  .facts {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 2px 12px;
    margin: 0;
  }

  .facts dt {
    color: var(--muted-color);
  }

  .facts dd {
    margin: 0;
  }

  .num {
    font-family: var(--code-font-stack);
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }

  .excerpt {
    margin: 8px 0 0;
    font-family: var(--code-font-stack);
    font-size: 0.75rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .state {
    margin: 0;
    padding: 12px;
    color: var(--muted-color);
  }

  .state.error {
    color: var(--danger-color);
  }

  @media (width < 900px) {
    .hint {
      display: none;
    }
  }
</style>
