<script lang="ts">
  /**
   * The split view (TASK-1.31.4): a tree's document, the editor, beside the
   * flow board or the graph, each a page of the forest in an iframe, kept in
   * step through the places they select (src/dev/split/protocol.ts). The
   * shell relays: the document's selection is shown on the other pane, and a
   * tree chosen on the other pane is opened in the document. Which address
   * keeps the place: /__dev/split/?tree=<tree>&view=board|graph&at=<bytes>.
   */
  import { onMount } from "svelte";
  import { paneMessageOf, paneName, sendPaneMessage } from "../split/protocol";
  import { onShellKey } from "../split/shell-key";
  import Split, { type PaneName } from "../split/Split.svelte";
  import { formatRange, isSecondView, parseRange, rememberSecondView, splitUrl, viewUrl, type Place, type SecondView, type ViewKind } from "../view-switch";

  const site = window.__devSite;
  const params = new URLSearchParams(location.search);
  const tree = params.get("tree") ?? "";
  const requested = params.get("view");
  /** The AST view is this split already (it has its own page), so asking for it here goes there. */
  const view: SecondView = isSecondView(requested) ? requested : "board";
  if (view === "ast") location.replace(splitUrl("ast", { tree, at: parseRange(params.get("at")) }, site));

  let place = $state<Place>({ tree, at: parseRange(params.get("at")) });
  let active = $state<PaneName>("first");
  let documentFrame = $state<HTMLIFrameElement>();
  let otherFrame = $state<HTMLIFrameElement>();
  /** The page of `kind` for `tree`. */
  const pageOf = (kind: ViewKind, of: string): string => viewUrl(kind, { tree: of, at: null }, site);
  /**
   * Load another tree in a pane. Through the window, not the iframe's `src`: a
   * pane can have gone elsewhere on its own (a link followed in the document),
   * and `src` would not load a page it already names.
   */
  const load = (frame: HTMLIFrameElement | undefined, url: string): void => {
    frame?.contentWindow?.location.replace(url);
  };

  const label = (kind: SecondView): string => (kind === "board" ? "Board" : kind === "graph" ? "Graph" : "Syntax tree");

  /** The address names the place, so a reload or a switch to another view keeps it. */
  const keepPlace = (): void => {
    const next = new URL(location.href);
    next.searchParams.set("tree", place.tree);
    if (place.at === null) next.searchParams.delete("at");
    else next.searchParams.set("at", formatRange(place.at));
    history.replaceState(history.state, "", next);
  };

  /** Tell the other pane where the document is. The graph holds whole trees and is loaded on the tree it focuses. */
  const showOther = (previous: string): void => {
    if (view === "graph") {
      if (place.tree !== previous) load(otherFrame, pageOf("graph", place.tree));
    } else if (otherFrame?.contentWindow) sendPaneMessage(otherFrame.contentWindow, { kind: "show", place });
  };

  const onMessage = (event: MessageEvent): void => {
    if (event.origin !== location.origin) return;
    const message = paneMessageOf(event.data);
    if (message === null || message.kind === "show") return;
    const fromDocument = event.source === documentFrame?.contentWindow;
    if (!fromDocument && event.source !== otherFrame?.contentWindow) return;
    if (message.kind === "ready") {
      // A board that has just loaded (or reloaded after a rebuild) starts from its own address: it is shown where the document is.
      if (!fromDocument && view === "board" && otherFrame?.contentWindow) sendPaneMessage(otherFrame.contentWindow, { kind: "show", place });
      return;
    }
    const next = message.place;
    if (fromDocument && next.at === null && place.at !== null && next.tree === place.tree && documentFrame?.contentWindow) {
      // A page says which tree it is on, with no place, only when it has just loaded (src/dev/source-edit/pane.ts): it is shown the
      // block the address names. Not tracked from the iframe's load event, which comes after this message on a reload, when a
      // rebuild gives the pane a new page and the shell has not changed.
      sendPaneMessage(documentFrame.contentWindow, { kind: "show", place });
    }
    if (next.tree === place.tree && next.at === null) return;
    const previous = place.tree;
    place = next;
    keepPlace();
    if (fromDocument) showOther(previous);
    else if (next.tree !== previous) {
      // A tree chosen on the other pane opens in the document; the graph is marked on it by loading there.
      load(documentFrame, pageOf("document", next.tree));
      if (view === "graph") load(otherFrame, pageOf("graph", next.tree));
    }
  };

  const onKeydown = (event: KeyboardEvent): void => {
    onShellKey(event, place.tree === "" ? null : place, view, site);
  };

  /** Closing the second pane leaves the document alone, at the place. */
  const close = (): void => {
    location.assign(viewUrl("document", place, site));
  };

  onMount(() => { rememberSecondView(view); });
</script>

<svelte:window onmessage={onMessage} onkeydown={onKeydown} />

{#if tree === ""}
  <p class="state">Name a tree: <code>?tree=0001&amp;view=board</code>.</p>
{:else}
  <div class="shell">
    <Split storageKey={`split-${view}`} firstLabel="Document" secondLabel={label(view)} onclose={close} bind:active>
      {#snippet first()}
        <iframe bind:this={documentFrame} title={`Tree ${tree}`} name={paneName("document")} src={pageOf("document", tree)}></iframe>
      {/snippet}
      {#snippet second()}
        <iframe bind:this={otherFrame} title={label(view)} name={paneName("second")} src={pageOf(view, tree)}></iframe>
      {/snippet}
    </Split>
  </div>
{/if}

<style>
  :global(body) {
    margin: 0;
  }

  .shell {
    display: grid;
    block-size: 100dvh;
    font-family: var(--body-font-stack);
    font-size: 0.8125rem;
    color: var(--text-color);
    background: var(--bg-color);
  }

  iframe {
    inline-size: 100%;
    block-size: 100%;
    border: 0;
  }

  .state {
    margin: 0;
    padding: 12px;
    color: var(--muted-color);
  }
</style>
