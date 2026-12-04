/**
 * Places between blocks, named and reached by keys (TASK-1.31.2). A key shows a
 * label at each place a block may go: Alt+G for where the block in view may
 * move, Alt+I for where a new block may be added (src/dev/hotkeys.ts). Typing
 * a label moves the block there, or opens the add palette for that place.
 *
 * A place is child `index` of a container in the file's tree, so each label also
 * carries its stable name, `containerId:index` with the tree's own node ids
 * (`r.4:2`, the third place in the fifth block of the root), as `data-gap`: the
 * same name for a given source on the page and in the tree view, which is how
 * tests name places. The typed labels are display ids, as for jumping (jump.ts):
 * assigned when shown, in document order.
 *
 * Only places the editor accepts are shown: a move's come from the server's
 * legal targets for the block (pending.ts placesFor), an addition's from what
 * may be inserted beside or inside each block in view (/__dev/ast-insertions).
 */
import type { Insertion, Side } from "../../build/prose/insertions";
import type { ViewFile, ViewNode } from "../../build/prose/view";
import { bindings, pressed } from "../hotkeys";
import { ADD_EVENT, blockInView, focusBlock, moveBlock, pageBehindFile, typing, type Block, type BlockRequest } from "./blocks";
import { addStyles, onContentSwapped } from "./core";
import { blocksNearView, hintIds } from "./jump";
import { placesFor } from "./pending";
import { elementOf, findById, postDev } from "./views";

/** A place a block may go: its stable name, where its label sits, and what typing it does. */
interface Gap {
  readonly name: string;
  readonly top: number;
  readonly left: number;
  readonly act: () => void;
}

interface Shown { readonly id: string; readonly gap: Gap; readonly label: HTMLElement }

let shown: Shown[] = [];
let typed = "";

/** The stable name of child `index` of `containerId`. */
export const gapName = (containerId: string, index: number): string => `${containerId}:${index}`;

const parentId = (id: string): string => id.split(".").slice(0, -1).join(".");
const indexIn = (id: string): number => Number(id.split(".").at(-1));

/** Where child `index` of `container` lies on the page: between the elements around it, else at the container's top. Null when nothing around it is drawn. */
const placeOf = (file: string, view: ViewFile, containerId: string, index: number): { readonly top: number; readonly left: number } | null => {
  const container = findById(view, containerId);
  if (container === undefined) return null;
  const drawn = (n: ViewNode | undefined): DOMRect | null => {
    const el = n === undefined ? null : elementOf(file, n);
    return el === null || el.getClientRects().length === 0 ? null : el.getBoundingClientRect();
  };
  const before = drawn(container.children[index - 1]);
  const after = drawn(container.children[index]);
  const own = before ?? after ?? drawn(container);
  if (own === null) return null;
  let y = before === null ? own.top : before.bottom;
  if (before !== null && after !== null) y = (before.bottom + after.top) / 2;
  return { top: y + window.scrollY, left: (after ?? before ?? own).left + window.scrollX };
};

// ---- the labels

const hide = (): void => {
  for (const s of shown) s.label.remove();
  shown = [];
  typed = "";
  window.removeEventListener("keydown", onGapKey, true);
};

const show = (gaps: readonly Gap[]): void => {
  hide();
  const ordered = [...gaps].sort((a, b) => a.top - b.top || a.left - b.left);
  const ids = hintIds(ordered.length);
  shown = ordered.map((gap, i) => {
    const label = document.createElement("span");
    label.className = "dev-gap-hint";
    label.textContent = ids[i]!;
    label.dataset["gap"] = gap.name;
    label.setAttribute("aria-hidden", "true");
    // Centred on the place, in the gutter: between two blocks, over neither one's text.
    label.style.insetBlockStart = `${gap.top}px`;
    label.style.insetInlineStart = `${Math.max(0, gap.left - 30)}px`;
    document.body.append(label);
    return { id: ids[i]!, gap, label };
  });
  separate(shown.map((s) => s.label));
  if (shown.length > 0) window.addEventListener("keydown", onGapKey, true);
};

/**
 * Keep the labels apart: two places can sit at one height (the end of a nested
 * list and the end of the list holding it), nearer than a label is wide. The
 * one further left steps further into the gutter, clear of the other.
 */
const separate = (labels: readonly HTMLElement[]): void => {
  const placed: DOMRect[] = [];
  const byRight = [...labels].sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left);
  for (const label of byRight) {
    let box = label.getBoundingClientRect();
    for (let clash = placed.find((p) => overlap(p, box)); clash !== undefined; clash = placed.find((p) => overlap(p, box))) {
      label.style.insetInlineStart = `${Math.max(0, clash.left + window.scrollX - box.width - LABEL_GAP)}px`;
      const moved = label.getBoundingClientRect();
      // At the page's edge with no room left: below the other instead.
      if (moved.left === box.left) label.style.insetBlockStart = `${clash.bottom + window.scrollY + LABEL_GAP + moved.height / 2}px`;
      box = label.getBoundingClientRect();
    }
    placed.push(box);
  }
};

const LABEL_GAP = 2;
const overlap = (a: DOMRect, b: DOMRect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Keys while the labels are shown: letters narrow them, a full label acts, anything else hides them. */
const onGapKey = (event: KeyboardEvent): void => {
  if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.key === "Backspace") { typed = typed.slice(0, -1); fade(); return; }
  const key = event.key.toLowerCase();
  if (event.key === "Escape" || key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) { hide(); return; }
  typed += key;
  const matching = shown.filter((s) => s.id.startsWith(typed));
  if (matching.length === 0) { hide(); return; }
  fade();
  const exact = matching.find((s) => s.id === typed);
  if (exact === undefined) return;
  hide();
  exact.gap.act();
};

const fade = (): void => {
  for (const s of shown) s.label.classList.toggle("dev-gap-hint--out", !s.id.startsWith(typed));
};

// ---- moving the block in view

/** The places `block` may move to, without its own (a move there changes nothing). */
const moveGaps = async (block: Block): Promise<Gap[]> => {
  const places = await placesFor(block.file, block.node.id);
  if (typeof places === "string") return [];
  const home = parentId(block.node.id);
  const at = indexIn(block.node.id);
  const gaps: Gap[] = [];
  for (const target of places) {
    if (target.targetId === home && (target.index === at || target.index === at + 1)) continue;
    const place = placeOf(block.file, block.view, target.targetId, target.index);
    if (place === null) continue;
    gaps.push({
      name: gapName(target.targetId, target.index),
      ...place,
      act: () => {
        void moveBlock(block, target).then((moved) => {
          if (!moved.ok) return;
          block.el.scrollIntoView({ block: "nearest" });
          focusBlock(block);
        });
      },
    });
  }
  return gaps;
};

// ---- adding a block

/** The palette for a new block at `side` of `anchor`, as the + opens it for above or below. */
const addAt = (anchor: Block, side: Side): void => {
  const rect = anchor.el.getBoundingClientRect();
  const top = (side === "before" ? rect.top : rect.bottom) + window.scrollY;
  document.dispatchEvent(new CustomEvent<BlockRequest>(ADD_EVENT, { detail: { block: anchor, at: { top, left: rect.left + window.scrollX }, touch: false, side } }));
};

/** The sides of `block` something may be added at, per the editor. */
const sidesFor = async (block: Block): Promise<ReadonlySet<Side>> => {
  const answer = await postDev("ast-insertions", { file: block.file }, { digest: block.view.digest, id: block.node.id, sides: "all" });
  const insertions = answer.ok ? (answer.body["insertions"] as readonly Insertion[] | undefined) ?? [] : [];
  return new Set(insertions.map((i) => i.side));
};

/**
 * The places a block may be added near the blocks in view: before the first of
 * a container, after each block, and inside an empty one; each named once (the
 * place after one block is the place before the next).
 */
const addGaps = async (): Promise<Gap[]> => {
  const blocks = await blocksNearView();
  const sides = await Promise.all(blocks.map(sidesFor));
  const gaps = new Map<string, Gap>();
  for (const [i, block] of blocks.entries()) {
    const id = block.node.id;
    const container = parentId(id);
    const at = indexIn(id);
    const offer = (name: string, index: number, side: Side, where: string): void => {
      if (gaps.has(name) || !sides[i]!.has(side)) return;
      const place = placeOf(block.file, block.view, where, index);
      if (place !== null) gaps.set(name, { name, ...place, act: () => { addAt(block, side); } });
    };
    if (at === 0) offer(gapName(container, 0), 0, "before", container);
    offer(gapName(container, at + 1), at + 1, "after", container);
    if (block.node.children.every((c) => c.role === "inline" || c.kind === "#text")) offer(gapName(id, 0), 0, "inside", id);
  }
  return [...gaps.values()];
};

// ---- keys

const onKey = (event: KeyboardEvent): void => {
  const keys = bindings();
  const action = (["move-to-gap", "add-at-gap"] as const).find((a) => pressed(event, a, keys));
  if (action === undefined || typing(event.target) || pageBehindFile()) return;
  event.preventDefault();
  void (async () => {
    if (action === "add-at-gap") { show(await addGaps()); return; }
    const block = await blockInView();
    if (block !== null) show(await moveGaps(block));
  })();
};

export const initGaps = (): void => {
  addStyles(`
.dev-gap-hint {
  position: absolute; z-index: var(--z-controls, 20); pointer-events: none; translate: 0 -50%;
  min-inline-size: 20px; padding: 1px 4px; text-align: center;
  font: 600 0.75rem/1.25 ui-monospace, monospace; text-transform: uppercase; letter-spacing: 0.04em;
  color: var(--text-color, #1b1b21); border: 1px dashed var(--link-color, #174d8b); border-radius: var(--radius-sm, 3px);
  background: var(--bg-color, #fff);
}
.dev-gap-hint--out { opacity: 0.3; }
`);
  document.addEventListener("keydown", onKey);
  // A swap replaces the blocks the places are between.
  onContentSwapped(hide);
  window.addEventListener("scroll", () => { if (shown.length > 0) hide(); }, { passive: true });
};
