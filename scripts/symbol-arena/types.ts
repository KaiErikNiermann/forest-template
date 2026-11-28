/** The data the arena page draws, written by `run.ts` as data.json. */

export type Column = "katex" | "editor";

/** How one column differs from the LaTeX drawing, measured on screenshots of the cells. */
export interface Difference {
  /** Ink box of the column, CSS px. */
  readonly ink: { readonly width: number; readonly height: number };
  /** Ink width and height over the LaTeX drawing's. */
  readonly widthRatio: number;
  readonly heightRatio: number;
  /** Total ink (stroke weight included) over the LaTeX drawing's: under 1 is lighter. */
  readonly weightRatio: number;
  /** Share of the ink that differs after the ink boxes are aligned (0 equal, 1 disjoint). */
  readonly diff: number;
}

export interface Entry {
  readonly id: string;
  readonly tex: string;
  readonly note: string | null;
  readonly source: "seed" | "symbol" | "cell";
  /** Content hash of what was compiled: the cache key and the SVG's file name. */
  readonly hash: string;
  readonly svg: string | null;
  readonly latexError: string | null;
  readonly katex: string | null;
  readonly katexError: string | null;
  /** Ink box of the LaTeX drawing, CSS px; null before it is measured or when it did not compile. */
  readonly latexInk: { readonly width: number; readonly height: number } | null;
  readonly differences: Readonly<Partial<Record<Column, Difference>>>;
}

export interface ArenaData {
  readonly generatedAt: string;
  /** Reference font size of all three columns, in CSS px (13pt). */
  readonly fontSizePx: number;
  readonly entries: readonly Entry[];
}
