import * as path from "node:path";
import { createRequire } from "node:module";
import katex from "katex";
import { hashFiles } from "../hash";
import { fileHash } from "../file-hash";
import { parseTree } from "../render/parse";
import type { Stage, StageContext } from "../types";
import { KATEX_MACROS, katexTrust } from "../../../theme/dev/javascript-source/katex-config";

/**
 * katex-check — fail the build on math KaTeX cannot render.
 *
 * Formulas are rendered at build time (render/math.ts) with KaTeX's
 * throwOnError off, so a broken one ships as KaTeX's inline error and nothing
 * else goes red. This stage checks every distinct formula with the same
 * settings (katex-config.ts) and fails the build on a ParseError.
 *
 * It reads forester's XML, through the renderer's own parser (parseTree), so it
 * sees exactly the TeX the renderer hands KaTeX: the math there is already
 * macro-expanded by forester, transclusions included. (It used to read the
 * published HTML for `\(…\)`, which build-time math removed: from then on it
 * found no formula at all, while reading every page, 7 s after each edit.)
 *
 * Two severities:
 *   - hard   a ParseError. The formula does not render. Fails the build.
 *   - soft   a `strict` diagnostic (an unrecognised Unicode character, `\\` in
 *            display mode). It renders, but with fallback metrics. Warns.
 */
const PAGES = "output/notes/**/index.xml";
const OUT_REL = "build/katex-check.json";
/**
 * Per-page extraction cache. Under `build/.cache/`, so `pnpm clean` clears it
 * and `fs.glob` (which skips `.cache`) can never see it as somebody's input.
 */
const EXTRACT_REL = "build/.cache/katex-check.pages.json";
const CODE_DEPS = [
  "theme/dev/javascript-source/katex-config.ts",
  "scripts/build/stages/katex-check.ts",
  // What counts as a formula is the renderer's parse.
  "scripts/build/render/parse.ts",
  "scripts/build/render/ast.ts",
];

/** Pages listed per distinct formula before the report starts eliding. */
const PAGES_PER_FAILURE = 5;

interface MathFailure {
  readonly tex: string;
  readonly message: string;
  readonly pages: readonly string[];
}

/** One formula that tripped a `strict` diagnostic, and where it shows up. */
interface SoftOccurrence {
  readonly message: string;
  readonly tex: string;
  readonly pages: readonly string[];
}

interface SoftDiagnostic {
  readonly code: string;
  /** Weighted by pages, so the number matches what a reader would encounter. */
  readonly count: number;
  readonly messages: readonly string[];
  /** Enough to actually go and fix them — the report is the work list. */
  readonly occurrences: readonly SoftOccurrence[];
}

export interface KatexReport {
  readonly version: 1;
  readonly mathRuns: number;
  readonly distinctFormulas: number;
  readonly failures: readonly MathFailure[];
  readonly soft: readonly SoftDiagnostic[];
}

/** One distinct formula, and every page it is rendered on. */
interface FormulaUse {
  readonly tex: string;
  readonly display: boolean;
  readonly pages: Set<string>;
}

/**
 * What one page contributed, in first-encounter order: the formula's index into
 * the cache's dictionary, and how many times the page runs it.
 */
type PageUse = readonly [formula: number, runs: number];

/**
 * Extraction cache — the parse half of this stage, per page.
 *
 * Parsing pages is most of the run, and an edit changes a handful of them out
 * of ~960. Keyed on each page's content hash (file-hash.ts, which reads a file
 * only when its size or mtime changed), so an untouched page is neither read
 * nor parsed; `fingerprint` covers the code that decides what counts as math.
 *
 * Formulas are interned into a shared dictionary rather than repeated per page:
 * transclusion means the same TeX recurs across hundreds of pages, and 368k
 * uses collapse to ~4.2k distinct strings.
 */
interface ExtractionCache {
  readonly version: 1;
  readonly fingerprint: string;
  readonly formulas: readonly { readonly tex: string; readonly display: boolean }[];
  readonly pages: Readonly<Record<string, { readonly key: string; readonly uses: readonly PageUse[] }>>;
}

/** One page's extraction: formula key → how many times the page runs it. */
interface CachedPage {
  /** SHA-256 of the page's bytes; a match means the extraction still holds. */
  readonly key: string;
  readonly uses: ReadonlyMap<string, number>;
}

/**
 * `display` and `tex` round-trip through this single string, which is also the
 * identity `formulas` is keyed by — two formulas differing only in mode are two
 * entries. The two-character prefix makes the inverse exact for any TeX.
 */
const formulaKey = (tex: string, display: boolean): string => `${display ? "D" : "I"} ${tex}`;
const texOf = (key: string): string => key.slice(2);
const displayOf = (key: string): boolean => key.startsWith("D");

/** `output/notes/00BJ/index.xml` → `00BJ`. */
const pageOf = (rel: string): string =>
  rel.replace(/^output\/notes\//, "").replace(/\/index\.xml$/, "") || "index";

/**
 * The build gate must agree with the browser about what parses, so it has to be
 * the same KaTeX. The theme bundles its own copy (esbuild resolves from
 * theme/dev/node_modules); this stage imports the root one. Compare them rather
 * than trusting two package.json ranges to stay aligned.
 */
function assertKatexVersionsAgree(ctx: StageContext): void {
  const themeRequire = createRequire(path.join(ctx.root, "theme", "dev", "package.json"));
  const themeVersion = (themeRequire("katex/package.json") as { version: string }).version;
  if (themeVersion !== katex.version) {
    throw new Error(
      `katex version mismatch: the theme bundles ${themeVersion}, this check uses ${katex.version}. ` +
        `They must match or the gate blesses math the browser rejects — align the "katex" ` +
        `dependency in package.json and theme/dev/package.json.`,
    );
  }
}

/**
 * Parse one page's XML as the renderer does and count each distinct formula, in
 * first-encounter order: every `tex` node anywhere in the parse (titles,
 * mainmatter, transcluded subtrees, backmatter).
 */
export function extractPage(xml: string): ReadonlyMap<string, number> {
  const uses = new Map<string, number>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as { readonly type?: unknown; readonly value?: unknown; readonly display?: unknown };
    if (node.type === "tex" && typeof node.value === "string") {
      const key = formulaKey(node.value, node.display === "block");
      uses.set(key, (uses.get(key) ?? 0) + 1);
      return;
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(parseTree(xml));
  return uses;
}

async function readExtraction(
  ctx: StageContext,
  fingerprint: string,
): Promise<ReadonlyMap<string, CachedPage>> {
  const abs = path.join(ctx.root, EXTRACT_REL);
  if (!(await ctx.fs.exists(abs))) return new Map();
  try {
    const parsed = JSON.parse((await ctx.fs.read(abs)).toString("utf-8")) as ExtractionCache;
    if (parsed.version !== 1 || parsed.fingerprint !== fingerprint) return new Map();
    const keys = parsed.formulas.map((f) => formulaKey(f.tex, f.display));
    const out = new Map<string, CachedPage>();
    for (const [page, entry] of Object.entries(parsed.pages)) {
      const uses = new Map<string, number>();
      for (const [id, runs] of entry.uses) {
        const key = keys[id];
        if (key === undefined) return new Map(); // dangling index — re-parse everything
        uses.set(key, runs);
      }
      out.set(page, { key: entry.key, uses });
    }
    return out;
  } catch {
    // A truncated or hand-edited cache is not worth failing over — re-parse.
    return new Map();
  }
}

async function writeExtraction(
  ctx: StageContext,
  fingerprint: string,
  pages: ReadonlyMap<string, CachedPage>,
): Promise<void> {
  const id = new Map<string, number>();
  const formulas: { tex: string; display: boolean }[] = [];
  const out: Record<string, { key: string; uses: PageUse[] }> = {};
  for (const [page, { key, uses }] of pages) {
    out[page] = {
      key,
      uses: [...uses].map(([fk, runs]): PageUse => {
        let index = id.get(fk);
        if (index === undefined) {
          index = formulas.length;
          id.set(fk, index);
          formulas.push({ tex: texOf(fk), display: displayOf(fk) });
        }
        return [index, runs];
      }),
    };
  }
  const abs = path.join(ctx.root, EXTRACT_REL);
  await ctx.fs.mkdir(path.dirname(abs));
  await ctx.fs.write(abs, `${JSON.stringify({ version: 1, fingerprint, formulas, pages: out })}\n`);
}

/**
 * Every distinct formula in the published pages, keyed by mode + source. The
 * same formula recurs across transclusions (368k runs collapse to ~4.2k
 * distinct), and one report line per distinct formula is what an author acts on.
 *
 * Pages whose bytes match the extraction cache are not re-parsed. `files` is
 * sorted and each page's uses keep first-encounter order, so the order formulas
 * are discovered in — and therefore the order they are reported in — is the
 * same whether a page was parsed now or last run.
 */
async function collectFormulas(
  ctx: StageContext,
  files: readonly string[],
  cached: ReadonlyMap<string, CachedPage>,
): Promise<{
  formulas: Map<string, FormulaUse>;
  mathRuns: number;
  pages: ReadonlyMap<string, CachedPage>;
  parsed: number;
}> {
  const formulas = new Map<string, FormulaUse>();
  const pages = new Map<string, CachedPage>();
  let mathRuns = 0;
  let parsed = 0;

  for (const abs of files) {
    // ctx.fs.glob yields absolute paths; the page id comes from the relative one.
    const page = pageOf(path.relative(ctx.root, abs));
    const key = await fileHash(ctx.root, abs);
    if (key === null) continue; // vanished since the glob: seen again next run
    const hit = cached.get(page);
    let uses: ReadonlyMap<string, number>;
    if (hit && hit.key === key) {
      uses = hit.uses;
    } else {
      uses = extractPage((await ctx.fs.read(abs)).toString("utf-8"));
      parsed += 1;
    }
    pages.set(page, { key, uses });

    for (const [fk, runs] of uses) {
      mathRuns += runs;
      const seen = formulas.get(fk);
      if (seen) seen.pages.add(page);
      else formulas.set(fk, { tex: texOf(fk), display: displayOf(fk), pages: new Set([page]) });
    }
  }
  return { formulas, mathRuns, pages, parsed };
}

/** Render every formula with the browser's settings, sorting the outcomes by severity. */
function renderAll(formulas: Iterable<FormulaUse>): {
  failures: MathFailure[];
  soft: SoftDiagnostic[];
} {
  const failures: MathFailure[] = [];
  const softCounts = new Map<
    string,
    { count: number; messages: Set<string>; occurrences: SoftOccurrence[] }
  >();

  const record = (code: string, msg: string, use: FormulaUse): void => {
    const bucket = softCounts.get(code) ?? {
      count: 0,
      messages: new Set<string>(),
      occurrences: [] as SoftOccurrence[],
    };
    bucket.count += use.pages.size;
    bucket.messages.add(msg);
    // One entry per formula, not per diagnostic: a formula with three stray
    // glyphs is one thing to go and edit.
    if (!bucket.occurrences.some((o) => o.tex === use.tex)) {
      bucket.occurrences.push({ message: msg, tex: use.tex, pages: [...use.pages].sort() });
    }
    softCounts.set(code, bucket);
  };

  for (const use of formulas) {
    const { tex, display, pages } = use;
    try {
      katex.renderToString(tex, {
        displayMode: display,
        macros: { ...KATEX_MACROS },
        trust: katexTrust,
        throwOnError: true,
        // Always "ignore" by design: KaTeX's own "warn" path writes straight to
        // console, which would bury the report under thousands of lines, so
        // these are collected and summarised instead.
        strict: (code: string, msg: string) => {
          if (code !== "htmlExtension") record(code, msg, use);
          return "ignore";
        },
      });
    } catch (error) {
      failures.push({
        tex,
        message: error instanceof Error ? error.message : String(error),
        pages: [...pages].sort(),
      });
    }
  }

  const soft = [...softCounts]
    .map(([code, b]) => ({
      code,
      count: b.count,
      messages: [...b.messages],
      occurrences: b.occurrences,
    }))
    .sort((a, b) => b.count - a.count);
  return { failures, soft };
}

/** Log the failures with their attribution, then throw to fail the build. */
function reportFailures(ctx: StageContext, failures: readonly MathFailure[]): never {
  for (const { tex, message, pages } of failures) {
    const shown = pages.slice(0, PAGES_PER_FAILURE).join(", ");
    const more =
      pages.length > PAGES_PER_FAILURE ? ` (+${pages.length - PAGES_PER_FAILURE} more)` : "";
    ctx.logger.error(`${message.split("\n")[0] ?? message}`);
    ctx.logger.error(`    in: ${tex.replaceAll(/\s+/g, " ").slice(0, 160)}`);
    ctx.logger.error(`    on: ${shown}${more}`);
  }
  throw new Error(
    `katex: ${failures.length} formula(s) fail to render — the browser will show them as raw TeX. ` +
      `Full report: ${OUT_REL}`,
  );
}

export const katexCheck: Stage<"katex-check"> = {
  name: "katex-check",
  // Not needed to show a page: after the page stages (types.ts, Stage.background).
  background: true,
  dependsOn: ["publish"],
  inputs: [PAGES, ...CODE_DEPS],
  outputs: [OUT_REL],
  run: async (ctx) => {
    assertKatexVersionsAgree(ctx);

    const files = await ctx.fs.glob([PAGES]);
    // The extraction depends on the code that decides what counts as math, so
    // an edit there has to invalidate every page's cached parse.
    const fingerprint = await hashFiles(ctx.root, await ctx.fs.glob(CODE_DEPS));
    const cached = await readExtraction(ctx, fingerprint);
    const { formulas, mathRuns, pages, parsed } = await collectFormulas(ctx, files, cached);
    await writeExtraction(ctx, fingerprint, pages);
    const { failures, soft } = renderAll(formulas.values());

    const report: KatexReport = {
      version: 1,
      mathRuns,
      distinctFormulas: formulas.size,
      failures,
      soft,
    };
    const outAbs = path.join(ctx.root, OUT_REL);
    await ctx.fs.mkdir(path.dirname(outAbs));
    await ctx.fs.write(outAbs, `${JSON.stringify(report, null, 2)}\n`);

    for (const { code, count, messages, occurrences } of soft) {
      ctx.logger.warn(
        `${code} ×${count} in ${occurrences.length} formula(s) — renders, but with fallback metrics`,
      );
      for (const message of messages.slice(0, 8)) ctx.logger.warn(`    ${message}`);
      ctx.logger.warn(`    where: ${OUT_REL}`);
    }

    if (failures.length > 0) reportFailures(ctx, failures);
    ctx.logger.info(
      `katex: ${formulas.size} distinct formula(s) across ${mathRuns} runs on ${files.length} pages ` +
        `(${parsed} re-parsed, ${files.length - parsed} cached) — all render`,
    );
  },
};
