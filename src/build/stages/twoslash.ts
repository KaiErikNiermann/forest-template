import * as path from "node:path";
import * as cheerio from "cheerio";
import type { Stage } from "../types";
import { hashFiles } from "../hash";
import { incrementalMap } from "../incremental";
import { createAnalyser } from "../twoslash/analyse";
import { hoverCount } from "../twoslash/nodes";
import { createRegistry, type Registry } from "../twoslash/registry";
import { createRenderer, type Renderer } from "../twoslash/render";

const IN_DIR = "build/stage/inline-assets";
const OUT_DIR = "build/stage/twoslash";
const CACHE_DIR = "build/.cache/twoslash";
/** A page that may have a Twoslash block: an element whose class includes twoslash (wider than the selector below, never narrower). */
const MAY_HAVE_BLOCK = /class="[^"]*\btwoslash\b/;

/** What a rendered block depends on besides its page: the twoslash code, and the packages that type-check and draw. */
const FINGERPRINT_INPUTS = [
  "src/build/twoslash/*.ts",
  "src/build/stages/twoslash.ts",
  "node_modules/twoslash/package.json",
  "node_modules/typescript/package.json",
  "node_modules/shiki/package.json",
  "node_modules/@shikijs/twoslash/package.json",
];

/**
 * twoslash: turn each `<pre class="code-block twoslash" data-twoslash="LANG">` (the
 * `\twoslash{lang}{code}` macro) into highlighted code whose names open their types.
 *
 * The block's language picks a backend (src/build/twoslash/registry.ts), which
 * type-checks the code and reports nodes; one renderer draws them for every language.
 * Results are cached in build/.cache/twoslash/<key>.json, keyed by language, code,
 * backend and its versions, so only a changed snippet runs its backend again.
 *
 * A backend that fails (a throw, a timeout, no backend for the language) leaves the
 * block as the plain `\codeblock` the client highlights, and the reason is a warning in
 * the build log: a type error in the snippet is not a failure, it is drawn as an error line.
 */
/** The stage over a set of backends: the build uses the registry's, a test its own. */
export const makeTwoslashStage = (makeRegistry: () => Registry): Stage<"twoslash"> => ({
  name: "twoslash",
  dependsOn: ["inline-assets"],
  inputs: [`${IN_DIR}/**/index.html`, ...FINGERPRINT_INPUTS],
  outputs: [`${OUT_DIR}/**/index.html`],
  run: async (ctx) => {
    const registry = makeRegistry();
    const analyse = createAnalyser({ registry, cacheDir: path.join(ctx.root, CACHE_DIR), fs: ctx.fs });
    let renderer: Promise<Renderer> | null = null;
    const getRenderer = (): Promise<Renderer> => (renderer ??= createRenderer());

    // Every page key carries the twoslash sources and package versions: an upgrade or a renderer edit redraws every block.
    const fingerprint = await hashFiles(ctx.root, await ctx.fs.glob(FINGERPRINT_INPUTS));

    const stats = { blocks: 0, checked: 0, cached: 0, failed: 0, hovers: 0 };

    const result = await incrementalMap(ctx, {
      cacheId: "twoslash",
      inputGlob: `${IN_DIR}/**/index.html`,
      inRoot: path.join(ctx.root, IN_DIR),
      outRoot: path.join(ctx.root, OUT_DIR),
      fingerprint,
      render: async (content, rel) => {
        const text = content.toString("utf-8");
        // Most pages have none: passed on as they are (see inline-verso.ts).
        if (!MAY_HAVE_BLOCK.test(text)) return text;
        const $ = cheerio.load(text);
        for (const el of $("pre.twoslash[data-twoslash]")) {
          const $pre = $(el);
          stats.blocks += 1;
          const lang = $pre.attr("data-twoslash") ?? "";
          try {
            const analysis = await analyse(lang, $pre.children("code").text());
            if (analysis.cached) stats.cached += 1;
            else stats.checked += 1;
            const html = await (await getRenderer()).render({ lang, result: analysis.result });
            const $block = $(html);
            const preSrc = $pre.attr("data-src");
            if (preSrc !== undefined) $block.attr("data-src", preSrc);
            const codeSrc = $pre.children("code").attr("data-src");
            if (codeSrc !== undefined) $block.children("code").attr("data-src", codeSrc);
            stats.hovers += hoverCount(analysis.result.nodes);
            for (const error of analysis.result.errors) ctx.logger.info(`${rel}: ${lang} snippet reports ${error}`);
            $pre.replaceWith($block);
          } catch (error) {
            // The plain code block the client highlights, with the reason in the log.
            stats.failed += 1;
            const reason = error instanceof Error ? error.message : String(error);
            ctx.logger.warn(`${rel}: Twoslash block left plain (${$pre.attr("data-src") ?? "no source span"}): ${reason}`);
            $pre.removeClass("twoslash").removeAttr("data-twoslash");
          }
        }
        return $.html();
      },
    });

    ctx.logger.info(
      `${String(stats.blocks)} Twoslash block(s): ${String(stats.checked)} checked, ${String(stats.cached)} from cache, ${String(stats.failed)} left plain, ${String(stats.hovers)} hover(s) (skipped ${String(result.skipped)} page(s), removed ${String(result.removed)})`,
    );
    await result.commit();
  },
});

export const twoslash = makeTwoslashStage(createRegistry);
