<script lang="ts">
  import "@appulsauce/ninja-keys";
  import type { INinjaAction, NinjaKeys } from "@appulsauce/ninja-keys";
  import { onMount } from "svelte";

  interface Props {
    /** Where the edge was dropped, in viewport px; the palette opens beside it. */
    x: number;
    y: number;
    actions: INinjaAction[];
    /** The palette closed without a choice (Escape, or a press outside it). */
    oncancel: () => void;
  }
  const { x, y, actions, oncancel }: Props = $props();

  let box = $state<HTMLDivElement>();
  let palette = $state<NinjaKeys>();
  /** The palette's own height, measured, so the frosted box hugs it. */
  let height = $state(0);
  let width = $state(0);

  /** Gap between the drop point and the box, and the box's least distance from
   *  the window edge. */
  const OFFSET = 12;
  const MARGIN = 8;

  /** Below and right of the drop point where it fits, else flipped to the
   *  other side, so the box never covers the point it belongs to. */
  const place = (at: number, size: number, room: number): number =>
    at + OFFSET + size + MARGIN <= room ? at + OFFSET : Math.max(MARGIN, at - OFFSET - size);
  const left = $derived(place(x, width, window.innerWidth));
  const top = $derived(place(y, height, window.innerHeight));
  const dark = document.documentElement.dataset.theme === "dark";

  onMount(() => {
    if (!palette || !box) return;
    const keys = palette;
    const host = box;
    keys.data = actions;
    keys.open();

    // ninja-keys draws its panel in its shadow root; follow that panel's height
    // (it changes as the result list grows and shrinks).
    let observer: ResizeObserver | undefined;
    void keys.updateComplete.then(() => {
      const content = keys.shadowRoot?.querySelector(".modal-content");
      if (!content) return;
      observer = new ResizeObserver(() => {
        height = content.getBoundingClientRect().height;
      });
      observer.observe(content);
    });

    const onClose = (): void => {
      oncancel();
    };
    const onOutside = (event: PointerEvent): void => {
      if (!event.composedPath().includes(host)) keys.close();
    };
    keys.addEventListener("close", onClose);
    window.addEventListener("pointerdown", onOutside, true);
    return () => {
      observer?.disconnect();
      keys.removeEventListener("close", onClose);
      window.removeEventListener("pointerdown", onOutside, true);
    };
  });
</script>

<div
  bind:this={box}
  bind:offsetWidth={width}
  class="link-palette frost-surface"
  style:left={`${String(left)}px`}
  style:top={`${String(top)}px`}
  style:block-size={`${String(height)}px`}
>
  <!-- openHotkey="" binds no open key: Ctrl K stays the main palette's. -->
  <ninja-keys bind:this={palette} class:dark placeholder="Attach a tree" openHotkey="" hideBreadcrumbs noAutoLoadMdIcons>
    <div slot="footer"></div>
  </ninja-keys>
</div>

<style>
  /*
   * A small, frosted variant of the command palette, opened next to the point
   * where an edge was dropped. The box is a containing block for fixed-position
   * descendants (contain: layout), so ninja-keys' full-viewport overlay and its
   * centred panel are laid out inside this box instead of across the screen.
   */
  .link-palette {
    --w: 22rem;

    /* left, top and block-size are set inline from the script (see `place`). */
    position: fixed;
    inline-size: min(var(--w), 100vi - 1rem);
    contain: layout;
    overflow: hidden;
    border: var(--border-hairline);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-popover);
  }

  .link-palette ninja-keys {
    --ninja-width: var(--w);
    --ninja-top: 0;
    /* The main palette's base: ninja-keys draws rows at 0.8125em and section
       labels at 0.75em of it, which this keeps at 13px and 12px. The palette is
       smaller in size, not in text. */
    --ninja-font-size: 1rem;
    --ninja-actions-height: 16rem;
    --ninja-overflow-background: transparent;
    --ninja-modal-background: transparent;
    --ninja-modal-shadow: none;
    --ninja-footer-background: transparent;
    --ninja-selected-background: var(--surface-hover);
  }
</style>
