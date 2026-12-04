<script lang="ts" module>
  export type PaneName = "first" | "second";
</script>

<script lang="ts">
  /**
   * Two panes side by side, and nothing more (TASK-1.31.4): a heading over
   * each, a divider to resize them by pointer or key, a key to move focus to
   * the other pane, a key and a button to close the second, and below a width
   * one pane at a time, switched by the same key or by its heading. The AST
   * view and the split view are both this component with their own panes in it.
   */
  import { X } from "@lucide/svelte";
  import { tick, type Snippet } from "svelte";
  import { splitKeyOf } from "./keys";
  import { clampRatio, DEFAULT_RATIO, KEY_STEP, loadRatio, saveRatio } from "./ratio";

  interface Props {
    first: Snippet;
    second: Snippet;
    firstLabel: string;
    secondLabel: string;
    /** Where the divider's place is remembered (localStorage), per kind of split. */
    storageKey: string;
    /** The second pane's close button and key; the host decides what closing means. */
    onclose: () => void;
    /** The pane that has focus, and so the one shown when only one fits. */
    active?: PaneName;
  }

  let { first, second, firstLabel, secondLabel, storageKey, onclose, active = $bindable("first") }: Props = $props();

  // The place is read once; `storageKey` names a kind of split and does not change.
  // svelte-ignore state_referenced_locally
  let ratio = $state(loadRatio(storageKey));
  let dragging = $state(false);
  let panes = $state<HTMLElement>();
  let divider = $state<HTMLElement>();
  let firstBody = $state<HTMLElement>();
  let secondBody = $state<HTMLElement>();

  const bodyOf = (which: PaneName): HTMLElement | undefined => (which === "first" ? firstBody : secondBody);

  /** Make `which` the active pane and put keyboard focus in it (an iframe takes it into its page). */
  export const focusPane = async (which: PaneName): Promise<void> => {
    active = which;
    await tick();
    const body = bodyOf(which);
    if (body === undefined) return;
    const frame = body.querySelector("iframe");
    if (frame !== null) {
      frame.focus();
      frame.contentWindow?.focus();
      return;
    }
    (body.querySelector<HTMLElement>("[tabindex='0'], button, a[href], input") ?? body).focus();
  };

  /** Focus moved by the pointer or Tab: the pane that holds it is the active one. */
  const syncActive = (): void => {
    for (const which of ["first", "second"] as const) {
      if (bodyOf(which)?.contains(document.activeElement) === true) active = which;
    }
  };

  const onKeydown = (event: KeyboardEvent): void => {
    const key = splitKeyOf(event);
    if (key === "focus") {
      event.preventDefault();
      void focusPane(active === "first" ? "second" : "first");
    } else if (key === "close") {
      event.preventDefault();
      onclose();
    }
  };

  /** The divider's centre now sits under the pointer at `clientX`. */
  const dragTo = (clientX: number): void => {
    if (panes === undefined || divider === undefined) return;
    const rect = panes.getBoundingClientRect();
    const width = divider.getBoundingClientRect().width;
    ratio = clampRatio((clientX - rect.left - width / 2) / (rect.width - width));
  };

  const onPointerdown = (event: PointerEvent): void => {
    if (event.button !== 0 || divider === undefined) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    divider.focus();
    dragging = true;
  };

  const onPointermove = (event: PointerEvent): void => {
    if (dragging) dragTo(event.clientX);
  };

  const onPointerup = (): void => {
    if (!dragging) return;
    dragging = false;
    saveRatio(storageKey, ratio);
  };

  const onDividerKey = (event: KeyboardEvent): void => {
    const next = ({ ArrowLeft: ratio - KEY_STEP, ArrowRight: ratio + KEY_STEP, Home: 0, End: 1, Enter: DEFAULT_RATIO } as Record<string, number | undefined>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    ratio = clampRatio(next);
    saveRatio(storageKey, ratio);
  };

  const reset = (): void => {
    ratio = DEFAULT_RATIO;
    saveRatio(storageKey, ratio);
  };
</script>

<svelte:window onkeydown={onKeydown} onblur={() => setTimeout(syncActive, 0)} />

<div class="split" style:--split-columns={`minmax(0, ${ratio}fr) var(--split-divider) minmax(0, ${1 - ratio}fr)`} data-dragging={dragging || undefined}>
  <div class="heads">
    <button type="button" class="tab" data-pane="first" aria-pressed={active === "first"} onclick={() => void focusPane("first")}>{firstLabel}</button>
    <span class="gap" aria-hidden="true"></span>
    <div class="second-head">
      <button type="button" class="tab" data-pane="second" aria-pressed={active === "second"} onclick={() => void focusPane("second")}>{secondLabel}</button>
      <button type="button" class="close" aria-label="Close the second pane" title="Close the second pane" onclick={onclose}><X size={14} aria-hidden="true" /></button>
    </div>
  </div>

  <div class="panes" bind:this={panes}>
    <section class="pane" data-pane="first" data-active={active === "first"} aria-label={firstLabel} onfocusin={syncActive}>
      <div class="body" bind:this={firstBody} tabindex="-1">{@render first()}</div>
    </section>
    <!-- The ARIA window splitter pattern: a focusable separator that takes the arrow keys; Svelte's list counts every separator as static. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the panes"
      aria-valuemin={Math.round(clampRatio(0) * 100)}
      aria-valuemax={Math.round(clampRatio(1) * 100)}
      aria-valuenow={Math.round(ratio * 100)}
      tabindex="0"
      bind:this={divider}
      onpointerdown={onPointerdown}
      onpointermove={onPointermove}
      onpointerup={onPointerup}
      onpointercancel={onPointerup}
      onkeydown={onDividerKey}
      ondblclick={reset}
    ></div>
    <section class="pane" data-pane="second" data-active={active === "second"} aria-label={secondLabel} onfocusin={syncActive}>
      <div class="body" bind:this={secondBody} tabindex="-1">{@render second()}</div>
    </section>
  </div>
</div>

<style>
  .split {
    --split-divider: 0.5rem;
    --split-head: 1.75rem;
    display: grid;
    grid-template-rows: var(--split-head) minmax(0, 1fr);
    min-block-size: 0;
    min-inline-size: 0;
  }

  .heads,
  .panes {
    display: grid;
    grid-template-columns: var(--split-columns);
    min-inline-size: 0;
    min-block-size: 0;
  }

  .heads {
    align-items: stretch;
    border-block-end: var(--border-hairline);
  }

  .second-head {
    display: flex;
    align-items: center;
    min-inline-size: 0;
  }

  .tab {
    flex: 1;
    min-inline-size: 0;
    block-size: 100%;
    padding-inline: 12px;
    font: inherit;
    font-size: 0.6875rem;
    font-weight: 400;
    letter-spacing: 0.06em;
    text-align: start;
    text-transform: uppercase;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--muted-color);
    background: transparent;
    border: 0;
    cursor: pointer;
  }

  /* The pane that has focus is told by its text alone: it is heavier and brighter. */
  .tab[aria-pressed="true"] {
    font-weight: 700;
    color: var(--text-color);
  }

  .tab:hover {
    background: var(--surface-hover);
  }

  .close {
    display: grid;
    place-items: center;
    flex: none;
    inline-size: 24px;
    block-size: 24px;
    margin-inline-end: 4px;
    padding: 0;
    color: var(--muted-color);
    background: transparent;
    border: 0;
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .close:hover {
    color: var(--text-color);
    background: var(--surface-hover);
  }

  .pane {
    display: grid;
    min-inline-size: 0;
    min-block-size: 0;
  }

  .body {
    min-inline-size: 0;
    min-block-size: 0;
    overflow: hidden;
    outline: none;
  }

  .body > :global(*) {
    inline-size: 100%;
    block-size: 100%;
  }

  /* While the divider is dragged the panes (their pages) stay out of the pointer's way. */
  .split[data-dragging] .body {
    pointer-events: none;
  }

  .divider {
    position: relative;
    cursor: col-resize;
    touch-action: none;
  }

  /* One hairline down the middle of a wider strip to grab, tinted on hover. */
  .divider::before {
    content: "";
    position: absolute;
    inset-block: 0;
    inset-inline-start: 50%;
    inline-size: 1px;
    background: var(--code-border-color);
  }

  .divider:hover,
  .split[data-dragging] .divider {
    background: var(--surface-hover);
  }

  .divider:focus-visible {
    outline: 1px dashed var(--link-color);
    outline-offset: -1px;
  }

  @supports (text-box: trim-both cap alphabetic) {
    .tab {
      text-box: trim-both cap alphabetic;
    }
  }

  /* Too narrow for two: one pane, chosen by its heading or the focus key. */
  @media (width < 900px) {
    .heads {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    }

    .panes {
      grid-template-columns: minmax(0, 1fr);
    }

    .gap,
    .divider {
      display: none;
    }

    /*
     * The panes share one cell and the one not shown is hidden, not removed:
     * a page in an iframe with no size (the board, the graph) draws NaN.
     */
    .pane {
      grid-area: 1 / 1;
    }

    .pane[data-active="false"] {
      visibility: hidden;
    }

    .tab[aria-pressed="true"] {
      background: var(--surface-color);
    }
  }
</style>
