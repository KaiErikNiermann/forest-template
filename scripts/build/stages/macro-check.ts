import * as path from "node:path";
import type { Stage, StageContext } from "../types";
import { buildInverseIndex, findHandrolls, lineOf, type Handroll, type MacroIndex } from "../macro-index";

/**
 * macro-check — fail the build when a tree spells out a macro's expansion and loses a
 * documented-symbol hover by doing so.
 *
 * `trees/base-macros.tree` defines `\def\N{\notation{<addr>}{\mathbb{N}}}`. Typing
 * `#{\mathbb{N}}` instead renders a pixel-identical glyph with no popover, so the
 * mistake is invisible on the page — this stage is the only thing that sees it.
 *
 * Two severities, the same split katex-check uses:
 *   - hard   the macro carries a `\notation`, so the handroll costs a real hover.
 *            Fails the build.
 *   - soft   a cosmetic duplicate (`\texttt{wp}` for `\cwp`). Warns.
 *
 * A hit is a CANDIDATE, not a verdict — `\like` expands to `\mathcal{L}`, but most
 * `\mathcal{L}`s in this forest are first-order languages or spaces of linear maps.
 * That is exactly why the cosmetic tier only warns, and why a legitimate spelling is
 * excused in the tree itself:
 *
 *   % macro-check: allow \mathbb{R}
 *
 * The standing case is a symbol's own documentation page: the tree a `\notation`
 * points AT should spell the glyph out, since using the macro there would hover-link
 * the symbol to the page you are already reading.
 *
 * Detection lives in ../macro-index.ts, a frozen spec mirrored by the VS Code
 * extension. This stage is I/O, severity policy and reporting only.
 */

const TREES = "trees/**/*.tree";
const BASE_MACROS = "trees/base-macros.tree";
const OUT_REL = "build/macro-check.json";
const CODE_DEPS = ["scripts/build/macro-index.ts", "scripts/build/macros.ts", "scripts/build/stages/macro-check.ts"];

/** Sites listed per macro before the report starts eliding. */
const SITES_PER_MACRO = 8;

interface Finding extends Handroll {
  readonly file: string;
  readonly line: number;
}

export interface MacroReport {
  readonly version: 1;
  readonly indexSize: number;
  readonly hard: readonly Finding[];
  readonly soft: readonly Finding[];
}

async function scan(ctx: StageContext, index: MacroIndex): Promise<readonly Finding[]> {
  const baseAbs = path.join(ctx.root, BASE_MACROS);
  const findings: Finding[] = [];
  for (const abs of await ctx.fs.glob([TREES])) {
    if (abs === baseAbs) continue; // the definitions themselves are not handrolls
    const src = (await ctx.fs.read(abs)).toString("utf-8");
    const file = path.relative(ctx.root, abs);
    for (const hit of findHandrolls(src, index))
      findings.push({ ...hit, file, line: lineOf(src, hit.startOffset) });
  }
  return findings;
}

/** Group by macro so the report is one line per thing to fix, not per occurrence. */
function summarise(findings: readonly Finding[]): readonly (readonly [string, readonly Finding[]])[] {
  const byMacro = new Map<string, Finding[]>();
  for (const f of findings) {
    const bucket = byMacro.get(f.macro) ?? [];
    bucket.push(f);
    byMacro.set(f.macro, bucket);
  }
  return [...byMacro].sort((a, b) => b[1].length - a[1].length);
}

function lines(group: readonly (readonly [string, readonly Finding[]])[]): readonly string[] {
  const out: string[] = [];
  for (const [macro, hits] of group) {
    const first = hits[0];
    if (!first) continue;
    const alts = first.alternatives.length > 0 ? ` (or \\${first.alternatives.join(", \\")})` : "";
    const tag = first.notation === null ? "" : `  [notation ${first.notation}]`;
    out.push(`${first.expansion} ×${hits.length} → use \\${macro}${alts}${tag}`);
    for (const h of hits.slice(0, SITES_PER_MACRO)) out.push(`    ${h.file}:${h.line}`);
    if (hits.length > SITES_PER_MACRO) out.push(`    … +${hits.length - SITES_PER_MACRO} more`);
  }
  return out;
}

export const macroCheck: Stage<"macro-check"> = {
  name: "macro-check",
  // Not needed to show a page: after the page stages (types.ts, Stage.background).
  background: true,
  dependsOn: [],
  inputs: [TREES, ...CODE_DEPS],
  outputs: [OUT_REL],
  run: async (ctx) => {
    const index = buildInverseIndex(
      (await ctx.fs.read(path.join(ctx.root, BASE_MACROS))).toString("utf-8"),
    );
    const findings = await scan(ctx, index);
    const hard = findings.filter((f) => f.notation !== null);
    const soft = findings.filter((f) => f.notation === null);

    const outAbs = path.join(ctx.root, OUT_REL);
    await ctx.fs.mkdir(path.dirname(outAbs));
    await ctx.fs.write(
      outAbs,
      `${JSON.stringify({ version: 1, indexSize: index.size, hard, soft } satisfies MacroReport, null, 2)}\n`,
    );

    for (const line of lines(summarise(soft))) ctx.logger.warn(line);

    if (hard.length === 0) {
      ctx.logger.info(
        `macro-check: no handrolled documented symbols (${index.size} macros indexed, ${soft.length} cosmetic)`,
      );
      return;
    }
    for (const line of lines(summarise(hard))) ctx.logger.error(line);
    throw new Error(
      `macro-check: ${hard.length} handrolled expansion(s) of documented symbols — each loses its ` +
        `hover popover. Use the macro, or excuse it with \`% macro-check: allow <expansion>\`. ` +
        `Full report: ${OUT_REL}`,
    );
  },
};
