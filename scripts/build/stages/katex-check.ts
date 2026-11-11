import { createHash } from "node:crypto";
import * as path from "node:path";
import { createRequire } from "node:module";
import katex from "katex";
import { hashFiles } from "../hash";
import { fromHtml } from "hast-util-from-html";
import type { Root, RootContent } from "hast";
import type { Stage, StageContext } from "../types";
import {
  KATEX_MACROS,
  MATH_IGNORED_TAGS,
  extractMath,
  katexTrust,
} from "../../../theme/dev/javascript-source/katex-config";

/**
 * katex-check — fail the build on math the browser cannot render.
 *
 * Forester does not render math; it emits `\(…\)` and the browser runs KaTeX at
 * load time (theme/dev/javascript-source/forester.ts). When KaTeX throws,
 * `katex/contrib/auto-render` catches the ParseError, logs to a console nobody
 * has open, and appends the raw TeX to the DOM — so a broken formula ships as
 * the literal string `\textsc {U-pi}` and nothing anywhere goes red.
 *
 * The check is possible at build time because the math in the published HTML is
 * already fully macro-expanded by forester (`\LT` has become
 * `\htmlData{notation=00GG}{\operatorname{\textrm{LT}}}` by then). This stage
 * therefore sees byte-identical input to the browser and needs no macro table
 * of its own — it shares forester.ts's exact settings via katex-config.ts.
 *
 * Two severities:
 *   - hard   a ParseError. The formula does not render. Fails the build.
 *   - soft   a `strict` diagnostic (an unrecognised Unicode character, `\\` in
 *            display mode). It renders, but with fallback metrics. Warns.
 *
 * Reading the PUBLISHED html rather than forester's XML is deliberate: the page
 * is what the browser gets, transclusions included, so a formula that only
 * appears via transclusion is still covered.
 */

const PAGES = "output/notes/**/index.html";
const OUT_REL = "build/katex-check.json";
/**
 * Per-page extraction cache. Under `build/.cache/`, so `pnpm clean` clears it
 * and `fs.glob` (which skips `.cache`) can never see it as somebody's input.
 */
const EXTRACT_REL = "build/.cache/katex-check.pages.json";
const CODE_DEPS = [
  "theme/dev/javascript-source/katex-config.ts",
  "scripts/build/stages/katex-check.ts",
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

const IGNORED = new Set<string>(MATH_IGNORED_TAGS);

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
 * Parsing the published HTML is ~98% of the run (7.2s against 0.16s to render
 * every distinct formula), and a tree edit republishes a handful of pages out
 * of ~880. Keyed on each page's own bytes, so an untouched page is never
 * re-parsed; `fingerprint` covers the code that decides what counts as math, so
 * editing katex-config.ts re-parses everything.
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

/** Text of every node the browser would hand to auto-render, ignoredTags pruned. */
function mathBearingText(node: Root | RootContent, sink: string[]): void {
  if (node.type === "text") {
    sink.push(node.value);
    return;
  }
  if (node.type === "element" && IGNORED.has(node.tagName)) return;
  if (node.type === "element" || node.type === "root") {
    for (const child of node.children) mathBearingText(child, sink);
  }
}

/** `output/notes/00BJ/index.html` → `00BJ`. */
const pageOf = (rel: string): string =>
  rel.replace(/^output\/notes\//, "").replace(/\/index\.html$/, "") || "index";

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

/** Parse one page and count each distinct formula, in first-encounter order. */
function extractPage(html: string): ReadonlyMap<string, number> {
  const texts: string[] = [];
  mathBearingText(fromHtml(html), texts);
  const uses = new Map<string, number>();
  for (const text of texts) {
    for (const { tex, display } of extractMath(text)) {
      const key = formulaKey(tex, display);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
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
    const content = await ctx.fs.read(abs);
    const key = createHash("sha256").update(content).digest("hex");
    const hit = cached.get(page);
    let uses: ReadonlyMap<string, number>;
    if (hit && hit.key === key) {
      uses = hit.uses;
    } else {
      uses = extractPage(content.toString("utf-8"));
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
