/**
 * check.ts — the batch check's bookkeeping: one result per formula or figure,
 * and the summary the recipe prints (rate, failure classes with examples).
 */

import type { Item } from "./collect";

export type Result =
  | { readonly item: Item; readonly status: "compiled"; readonly passes: number }
  | { readonly item: Item; readonly status: "failed"; readonly reason: string; readonly detail: string }
  /** The page's span no longer names source text: the build is older than the trees. Not a compile result. */
  | { readonly item: Item; readonly status: "unreadable"; readonly reason: string };

export interface FailureClass {
  readonly reason: string;
  readonly count: number;
  readonly examples: readonly { readonly span: string; readonly page: string; readonly kind: string }[];
}

export interface Summary {
  readonly total: number;
  readonly compiled: number;
  readonly failed: number;
  readonly unreadable: number;
  /** compiled / (compiled + failed), in percent: items whose source could be read and built. */
  readonly rate: number;
  readonly classes: readonly FailureClass[];
}

const EXAMPLES = 3;

export const summarize = (results: readonly Result[]): Summary => {
  const compiled = results.filter((r) => r.status === "compiled").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const byReason = new Map<string, Result[]>();
  for (const r of results) {
    if (r.status === "compiled") continue;
    byReason.set(r.reason, [...(byReason.get(r.reason) ?? []), r]);
  }
  const classes = [...byReason]
    .map(([reason, rs]): FailureClass => ({
      reason,
      count: rs.length,
      examples: rs.slice(0, EXAMPLES).map(({ item }) => ({ span: item.span, page: item.page, kind: item.kind })),
    }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  return {
    total: results.length,
    compiled,
    failed,
    unreadable: results.length - compiled - failed,
    rate: compiled + failed === 0 ? 100 : (100 * compiled) / (compiled + failed),
    classes,
  };
};
