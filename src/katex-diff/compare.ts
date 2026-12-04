/**
 * Render one formula with a given KaTeX and compare two renderings.
 *
 * The settings are the build's (katex-config.ts, as render/math.ts passes them),
 * so a rendering here is what a published page would hold. Diagnostics are
 * collected rather than printed: a strict callback result for the KaTeX
 * versions that route warnings through it, and `console.warn` for the older
 * ones that print them (0.19 moved "no character metrics" from the second to
 * the first, so both channels are read and merged).
 */
import { createRequire } from "node:module";
import * as path from "node:path";
import { KATEX_MACROS, katexTrust } from "../../theme/dev/javascript-source/katex-config";

export interface Formula {
  readonly tex: string;
  readonly display: boolean;
  readonly pages: readonly string[];
}

export interface Rendering {
  readonly html: string;
  /** The ParseError message, or null when the formula parses. */
  readonly error: string | null;
  /** `code: message` for each strict diagnostic and warning, in order. */
  readonly diagnostics: readonly string[];
}

/** The part of KaTeX's API this module calls. */
export interface KatexApi {
  readonly version: string;
  renderToString(tex: string, options: Record<string, unknown>): string;
}

/** `katex` as installed under `dir/node_modules`. */
export const loadKatex = (dir: string): KatexApi =>
  createRequire(path.join(dir, "package.json"))("katex") as KatexApi;

export const renderFormula = (katex: KatexApi, formula: Formula): Rendering => {
  const diagnostics: string[] = [];
  const options = (throwOnError: boolean): Record<string, unknown> => ({
    displayMode: formula.display,
    macros: { ...KATEX_MACROS },
    trust: katexTrust,
    strict: (code: string, message: string): "ignore" => {
      if (code !== "htmlExtension") diagnostics.push(`${code}: ${message}`);
      return "ignore";
    },
    throwOnError,
  });
  const warn = console.warn;
  console.warn = (...args: unknown[]): void => {
    diagnostics.push(`console: ${args.map(String).join(" ")}`);
  };
  try {
    let error: string | null = null;
    try {
      katex.renderToString(formula.tex, options(true));
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    }
    // The shipped HTML is the throwOnError:false one: a failure is KaTeX's inline error.
    diagnostics.length = 0;
    const html = katex.renderToString(formula.tex, options(false));
    return { html, error, diagnostics: [...diagnostics] };
  } finally {
    console.warn = warn;
  }
};

/**
 * The class names KaTeX 0.18.0 prefixed with `katex-` (its changelog: "prefix css
 * classes", a breaking change for stylesheets). Read off the two stylesheets'
 * class lists, not from the changelog, which does not list them.
 */
export const PREFIXED_CLASSES: readonly string[] = [
  "accent", "base", "fix", "hdashline", "hline", "inner", "newline", "overlay", "overline",
  "root", "rule", "sizing", "smash", "sout", "stretchy", "strut", "tag", "thinbox", "underline", "vbox",
];

// eslint-disable-next-line security/detect-non-literal-regexp -- built from the constant list above
const PREFIXED = new RegExp(`^katex-(${PREFIXED_CLASSES.join("|")})$`);

/** The markup with the 0.18.0 class prefix taken off again, so it reads like an older version's. */
export const unprefixClasses = (html: string): string =>
  html.replaceAll(/class="([^"]*)"/g, (_all, value: string) =>
    `class="${value.split(" ").map((token) => PREFIXED.exec(token)?.[1] ?? token).join(" ")}"`);

export type Verdict =
  /** The same bytes. */
  | "identical"
  /** The same once the class prefix is taken off. */
  | "prefix-only"
  /** Different markup beyond the prefix. */
  | "markup"
  | "error-new"
  | "error-gone"
  | "error-message";

export interface Comparison {
  readonly verdict: Verdict;
  readonly diagnosticsChanged: boolean;
  /** For `markup`: the differing stretch of each side, digits folded to `#`, to bucket by. */
  readonly signature: string | null;
}

const fold = (text: string): string => text.replaceAll(/\d+(\.\d+)?/g, "#");

/** The stretch between the common prefix and the common suffix, `radius` characters of context each side. */
export const differingStretch = (a: string, b: string, radius = 40): [string, string] => {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const from = Math.max(0, start - radius);
  return [a.slice(from, endA + radius), b.slice(from, endB + radius)];
};

export const compareRenderings = (before: Rendering, after: Rendering): Comparison => {
  const diagnosticsChanged = before.diagnostics.join("\n") !== after.diagnostics.join("\n");
  let verdict: Verdict;
  let signature: string | null = null;
  if (before.error === null && after.error !== null) verdict = "error-new";
  else if (before.error !== null && after.error === null) verdict = "error-gone";
  else if (before.error !== after.error) verdict = "error-message";
  else if (before.html === after.html) verdict = "identical";
  else if (unprefixClasses(after.html) === before.html) verdict = "prefix-only";
  else {
    verdict = "markup";
    const [was, now] = differingStretch(before.html, unprefixClasses(after.html));
    signature = `${fold(was)}\n=>\n${fold(now)}`;
  }
  return { verdict, diagnosticsChanged, signature };
};
