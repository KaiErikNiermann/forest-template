/** Where a split's divider sits: the share of the width the first pane takes, kept per kind of split. */

export const DEFAULT_RATIO = 0.5;
const MIN_RATIO = 0.2;
const MAX_RATIO = 0.8;
/** One arrow key press on the divider. */
export const KEY_STEP = 0.05;

export const clampRatio = (ratio: number): number => Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));

const key = (name: string): string => `forester-dev-split-ratio:${name}`;

export const loadRatio = (name: string): number => {
  try {
    const saved = Number(localStorage.getItem(key(name)));
    if (Number.isFinite(saved) && saved > 0) return clampRatio(saved);
  } catch { /* storage unavailable: the default */ }
  return DEFAULT_RATIO;
};

export const saveRatio = (name: string, ratio: number): void => {
  try { localStorage.setItem(key(name), String(ratio)); } catch { /* storage unavailable: nothing kept */ }
};
