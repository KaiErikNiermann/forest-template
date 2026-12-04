/**
 * The KaTeX configuration, in one place.
 *
 * Math is rendered at BUILD time (src/build/render/math.ts), so a page
 * paints finished formulas; a malformed one renders as KaTeX's inline error,
 * which the katex-check gate fails the build on. The browser still runs
 * auto-render for math in content that did not come through the build (a
 * popover's injected summary), with the same settings.
 *
 * Three consumers therefore need byte-identical settings, or the gate would
 * bless math the renderer rejects (and vice versa):
 *
 *   - src/build/render/math.ts             — the real render, at build time
 *   - theme/dev/javascript-source/forester.ts  — auto-render, for injected content
 *   - src/build/stages/katex-check.ts      — the build-time gate
 *
 * This module has no imports precisely so both can use it: one is bundled for
 * the browser by esbuild, the other runs under tsx in Node.
 */

export interface MathDelimiter {
  readonly left: string;
  readonly right: string;
  readonly display: boolean;
}

/** Scanned left-to-right, first match wins — the order auto-render uses. */
export const MATH_DELIMITERS: readonly MathDelimiter[] = [
  { left: "$$", right: "$$", display: true },
  { left: String.raw`\(`, right: String.raw`\)`, display: false },
  { left: String.raw`\[`, right: String.raw`\]`, display: true },
];

/**
 * Elements whose text is never math — code samples that legitimately show `\(`.
 * `as const` rather than `readonly string[]`: auto-render types this field as
 * `keyof HTMLElementTagNameMap`, and the literal types satisfy it without this
 * module having to reference a DOM type it cannot see from Node.
 */
export const MATH_IGNORED_TAGS = [
  "script",
  "noscript",
  "style",
  "textarea",
  "pre",
  "code",
  "option",
] as const;

/**
 * Macros KaTeX needs that forester does not expand for it.
 *
 * `\textsc` is the interesting one: it is real LaTeX, so figures compiled
 * through the LaTeX pipeline have always rendered it, but KaTeX does not
 * implement it — every `#{\textsc{…}}` in the forest was silently falling back
 * to raw text on the web. KaTeX has no small-caps font, so `\mathsf` stands in.
 */
export const KATEX_MACROS: Readonly<Record<string, string>> = {
  "\\cf": String.raw`\texttt{#1}`,
  "\\mc": String.raw`\mathcal{#1}`,
  "\\textsc": String.raw`\mathsf{#1}`,
};

/**
 * `\htmlData` only — it is how `\notation` marks a documented symbol. It can set
 * nothing but data-* attributes, so it cannot inject markup or URLs;
 * `\htmlStyle`/`\htmlClass`/`\htmlId`/`\href` stay untrusted and render as inert
 * KaTeX error text.
 */
export const katexTrust = (context: { readonly command: string }): boolean =>
  context.command === String.raw`\htmlData`;

export type StrictAction = "ignore" | "warn" | "error";

/**
 * Default strict ("warn") logs "htmlExtension" once per annotated symbol.
 * Silence that one code; keep every other strict diagnostic.
 */
export const katexStrict = (errorCode: string): StrictAction =>
  errorCode === "htmlExtension" ? "ignore" : "warn";

/**
 * The options a formula is drawn with at build time (src/build/render/math.ts), and by the
 * dev page when it draws a just-written formula before the rebuild (src/dev/source-edit/math.ts),
 * which passes the forest's own macros as `extra` since forester has not expanded them there.
 * The macros object is fresh per call: KaTeX records a formula's \def's in it.
 */
export const katexOptions = (display: boolean, extra: Readonly<Record<string, string>> = {}) => ({
  displayMode: display,
  macros: { ...extra, ...KATEX_MACROS },
  trust: katexTrust,
  strict: katexStrict,
  throwOnError: false,
});

/**
 * Split a text run into its math spans, the way auto-render does: scan left to
 * right, take the earliest opening delimiter, and read to its matching closer.
 * An unclosed delimiter is not math — skip past it and keep scanning.
 *
 * Shared so the build checks exactly the spans the browser will try to render.
 */
export function extractMath(text: string): readonly { tex: string; display: boolean }[] {
  const found: { tex: string; display: boolean }[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let best: { delim: MathDelimiter; at: number } | null = null;
    for (const delim of MATH_DELIMITERS) {
      const at = text.indexOf(delim.left, cursor);
      if (at !== -1 && (best === null || at < best.at)) best = { delim, at };
    }
    if (best === null) break;
    const open = best.at + best.delim.left.length;
    const close = text.indexOf(best.delim.right, open);
    if (close === -1) {
      cursor = open;
      continue;
    }
    found.push({ tex: text.slice(open, close), display: best.delim.display });
    cursor = close + best.delim.right.length;
  }
  return found;
}
