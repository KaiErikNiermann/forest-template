/**
 * The wire format between the in-page probe and the stage that drives it.
 *
 * It lives here, free of both DOM and Node types, because the two ends are
 * typechecked by different programs: the probe by scripts/dev/tsconfig.json
 * (DOM lib, no Node) and the stage by the root tsconfig (Node lib, no DOM).
 * A shared type in either one would drag that program's globals into the other.
 */

export interface MathLayoutFinding {
  readonly kind: "overflow" | "wrap";
  /** TeX source, read back from KaTeX's own MathML annotation. */
  readonly tex: string;
  /** Address of the nearest enclosing subtree, or the page's own address. */
  readonly section: string;
  /** overflow: pixels past the column edge. wrap: 0. */
  readonly overflowPx: number;
  /** wrap: how many line boxes the formula occupies. overflow: 1. */
  readonly lines: number;
  /** Width of the containing column, so a report can say what the budget was. */
  readonly columnPx: number;
}
