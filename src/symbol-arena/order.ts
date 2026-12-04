/** How the arena orders and words its rows; shared by the page and the console report, free of Node and DOM. */
import type { Column, Difference, Entry } from "./types";

export type SortMode = Column | "worst";

/** The difference an entry is ranked by under `mode`; -1 when it was not measured, so those sort last. */
export const sortKey = (entry: Pick<Entry, "differences">, mode: SortMode): number => {
  const found = mode === "worst" ? Object.values(entry.differences) : [entry.differences[mode]];
  return Math.max(-1, ...found.flatMap((d) => (d === undefined ? [] : [d.diff])));
};

export const sortedEntries = <T extends Pick<Entry, "differences" | "id">>(entries: readonly T[], mode: SortMode): T[] =>
  [...entries].sort((a, b) => sortKey(b, mode) - sortKey(a, mode) || a.id.localeCompare(b.id));

/** `×1.04` for a ratio, or `=` when it is within 1% of 1. */
export const ratioText = (ratio: number): string => (Math.abs(ratio - 1) < 0.01 ? "=" : `×${ratio.toFixed(2)}`);

export const percent = (share: number): string => `${Math.round(share * 100)}%`;

export const describe = (difference: Difference): string => `w ${ratioText(difference.widthRatio)}  h ${ratioText(difference.heightRatio)}  ink ${ratioText(difference.weightRatio)}  diff ${percent(difference.diff)}`;
