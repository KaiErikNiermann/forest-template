/**
 * The arena's KaTeX column, rendered the way the build renders published math
 * (scripts/build/render/math.ts): katex-config.ts's settings and macros, plus
 * the forest's own math macros, which forester expands before KaTeX sees a
 * formula in a page and which a raw cell therefore still names.
 */
import katex from "katex";
import { KATEX_MACROS, katexStrict, katexTrust } from "../../theme/dev/javascript-source/katex-config";
import type { EditorMacro } from "../build/editor-macros";

export interface KatexOutcome {
  readonly html: string | null;
  readonly error: string | null;
}

/** MathLive's macro table as KaTeX's: the body text, with `#1` placeholders as they are. */
export const katexMacros = (forest: Readonly<Record<string, EditorMacro>>): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(forest).map(([name, macro]) => [`\\${name}`, macro.def])),
  ...KATEX_MACROS,
});

export const renderKatex = (tex: string, macros: Readonly<Record<string, string>>): KatexOutcome => {
  try {
    const html = katex.renderToString(tex, {
      displayMode: false,
      macros: { ...macros },
      trust: katexTrust,
      strict: katexStrict,
      throwOnError: true,
    });
    return { html, error: null };
  } catch (error) {
    return { html: null, error: error instanceof Error ? error.message : String(error) };
  }
};
