/**
 * Jump to a block by typing its id (TASK-1.31.1). A key (Alt+J by default,
 * src/dev/hotkeys.ts) shows a short id beside every block in or near the
 * viewport, as browser link-hint extensions do; typing an id focuses that
 * block's handle, where the other block keys (add, delete, move) then act.
 * Escape, or a key no id starts with, hides the ids.
 *
 * Display ids only (the design on TASK-1.31): home-row letters in document
 * order, one letter while they suffice, else two for every block, so no id is
 * a prefix of another. They are assigned when shown and mean nothing after.
 */
import { bindings, pressed } from "../hotkeys";
import { blockAt, focusBlock, pageBehindFile, typing, type Block } from "./blocks";
import { addStyles, onContentSwapped } from "./core";

/** Home row first, then the rows above it. */
const LETTERS: readonly string[] = [..."asdfjklghertyuiowqp"];
/** How far past the viewport's edges blocks still get an id, in viewport heights. */
const MARGIN = 0.5;

interface Hint { readonly id: string; readonly block: Block; readonly label: HTMLElement }

let shown: Hint[] = [];
let typed = "";

/** `count` ids, all of one length: one letter each while they suffice, else two. */
export const hintIds = (count: number): string[] => {
  if (count <= LETTERS.length) return LETTERS.slice(0, count);
  const ids: string[] = [];
  for (const a of LETTERS) for (const b of LETTERS) ids.push(a + b);
  return ids.slice(0, count);
};

/** The movable blocks in or near the viewport, in document order, each once. */
export const blocksNearView = async (): Promise<Block[]> => {
  const top = -window.innerHeight * MARGIN;
  const bottom = window.innerHeight * (1 + MARGIN);
  const seen = new Set<HTMLElement>();
  const out: Block[] = [];
  for (const el of document.querySelectorAll<HTMLElement>("article [data-src]")) {
    const rect = el.getBoundingClientRect();
    if (rect.bottom < top || rect.top > bottom || rect.height === 0 || getComputedStyle(el).display.startsWith("inline")) continue;
    // A table's rows and cells have no gutter of their own (an id there would sit on the column before): the table gets one.
    if (el.matches("tr, td, th")) continue;
    // Only what is shown: not inside a closed section (backlinks, related) or hidden by the page's styles.
    if (el.closest("details:not([open])") !== null || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const block = await blockAt(el);
    if (block === null || block.el !== el || seen.has(block.el)) continue;
    seen.add(block.el);
    out.push(block);
  }
  return out;
};

const hide = (): void => {
  for (const hint of shown) hint.label.remove();
  shown = [];
  typed = "";
  window.removeEventListener("keydown", onHintKey, true);
};

/** Labels beside each block's top-left corner, in the gutter, positioned over the page so nothing moves. */
const show = async (): Promise<void> => {
  hide();
  const blocks = await blocksNearView();
  const ids = hintIds(blocks.length);
  shown = blocks.map((block, i) => {
    const label = document.createElement("span");
    label.className = "dev-jump-hint";
    label.textContent = ids[i]!;
    label.setAttribute("aria-hidden", "true");
    const rect = block.el.getBoundingClientRect();
    label.style.insetBlockStart = `${rect.top + window.scrollY}px`;
    label.style.insetInlineStart = `${Math.max(0, rect.left + window.scrollX - 30)}px`;
    document.body.append(label);
    return { id: ids[i]!, block, label };
  });
  if (shown.length > 0) window.addEventListener("keydown", onHintKey, true);
};

/** Keys while the ids are shown: letters narrow them, a full id jumps, anything else hides them. */
const onHintKey = (event: KeyboardEvent): void => {
  if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const key = event.key.toLowerCase();
  if (event.key === "Backspace") {
    typed = typed.slice(0, -1);
    for (const hint of shown) hint.label.classList.toggle("dev-jump-hint--out", !hint.id.startsWith(typed));
    return;
  }
  if (event.key === "Escape" || key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) { hide(); return; }
  typed += key;
  const matching = shown.filter((h) => h.id.startsWith(typed));
  if (matching.length === 0) { hide(); return; }
  for (const hint of shown) hint.label.classList.toggle("dev-jump-hint--out", !hint.id.startsWith(typed));
  const exact = matching.find((h) => h.id === typed);
  if (exact === undefined) return;
  hide();
  exact.block.el.scrollIntoView({ block: "nearest" });
  focusBlock(exact.block);
};

const onKey = (event: KeyboardEvent): void => {
  if (!pressed(event, "jump-to-block", bindings()) || typing(event.target) || pageBehindFile()) return;
  event.preventDefault();
  void show();
};

export const initJump = (): void => {
  addStyles(`
.dev-jump-hint {
  position: absolute; z-index: var(--z-controls, 20); pointer-events: none;
  min-inline-size: 20px; padding: 1px 4px; text-align: center;
  font: 600 0.75rem/1.25 ui-monospace, monospace; text-transform: uppercase; letter-spacing: 0.04em;
  color: var(--text-color, #1b1b21); border-radius: var(--radius-sm, 3px);
  background: color-mix(in srgb, var(--link-color, #174d8b) 22%, var(--bg-color, #fff));
}
.dev-jump-hint--out { opacity: 0.3; }
`);
  document.addEventListener("keydown", onKey);
  // A swap replaces the blocks the ids point at.
  onContentSwapped(hide);
  window.addEventListener("scroll", () => { if (shown.length > 0) hide(); }, { passive: true });
};
