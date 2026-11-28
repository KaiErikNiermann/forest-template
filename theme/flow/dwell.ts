/**
 * Notices when a pointer has stayed in one place for a while. Used while an
 * edge is being dragged: holding still over empty canvas drops the edge there
 * and asks which tree to attach (Board.svelte).
 *
 * "Still" allows `tolerance` px of drift from where the pause began, so a hand
 * that trembles still counts; moving further starts the wait again from the
 * new spot.
 */
export interface DwellOptions {
  /** How long the pointer must stay put, in ms. */
  ms: number;
  /** How far it may drift and still count as put, in CSS px. */
  tolerance: number;
  /** How long after a pause begins it is shown as one (`onArm`), in ms. */
  armAfter: number;
  /** The pause has lasted `armAfter`; `remaining` ms are left until `onDwell`. */
  onArm: (x: number, y: number, remaining: number) => void;
  /** The pointer moved off before the pause completed. */
  onDisarm: () => void;
  /** The pause completed at (x, y). Return false to wait for the next pause. */
  onDwell: (x: number, y: number) => boolean;
}

export interface Dwell {
  move: (x: number, y: number) => void;
  stop: () => void;
}

export const watchDwell = (opts: DwellOptions): Dwell => {
  let origin: { x: number; y: number } | null = null;
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  let dwellTimer: ReturnType<typeof setTimeout> | undefined;
  let armed = false;

  const clear = (): void => {
    clearTimeout(armTimer);
    clearTimeout(dwellTimer);
    if (armed) opts.onDisarm();
    armed = false;
  };

  const begin = (x: number, y: number): void => {
    clear();
    origin = { x, y };
    armTimer = setTimeout(() => {
      armed = true;
      opts.onArm(x, y, opts.ms - opts.armAfter);
    }, opts.armAfter);
    dwellTimer = setTimeout(() => {
      armed = false;
      if (!opts.onDwell(x, y)) origin = null;
    }, opts.ms);
  };

  return {
    move: (x, y) => {
      if (origin && Math.hypot(x - origin.x, y - origin.y) <= opts.tolerance) return;
      begin(x, y);
    },
    stop: () => {
      clear();
      origin = null;
    },
  };
};
