/**
 * A `\codeblock{lang}{body}` call (or its Twoslash mode, `\twoslash{lang}{body}`) as
 * source text, split so an edit can change the macro, the language or the body and
 * leave every other byte of the call alone.
 *
 * The body is kept verbatim: nothing is escaped or trimmed here. What an editor
 * shows is the body as the page draws it (shownBody: edge lines and common
 * indent stripped), and placeBody puts an edited one back in the source's own
 * layout, so the block stays where it sat in the tree.
 * What a body may hold is only what forester's own lexer allows in a braced
 * group, which `codeBlockProblem` checks before anything is written.
 *
 * Pure and environment-neutral, like ./text-edit.ts: the page's editor
 * (src/dev/source-edit/codeblock.ts) and the unit tests share it.
 */

import { matchBrace } from "@forester/core";
import { normalizeCodeWhitespace } from "../../../theme/dev/javascript-source/code-whitespace";

/** The two calls with this shape: a plain block, and one the build type-checks so its names show their types on hover. */
export type CodeBlockMacro = "codeblock" | "twoslash";

export interface CodeBlockSource {
  readonly macro: CodeBlockMacro;
  /** The language argument as written, braces excluded (`python`, or ` python ` when spaced). */
  readonly lang: string;
  /** What stands between the language's `}` and the body's `{`: whitespace, and the `!` of a raw group. */
  readonly gap: string;
  /** The text between the body's braces, byte for byte. */
  readonly body: string;
}

const HEAD = /^\\(codeblock|twoslash)\s*\{/;
const GAP = /^\s*!?\s*\{/;

/** `\codeblock{python}{…}` (or `\twoslash`) as its parts, or `null` when the text is not exactly one such call. */
export const parseCodeBlock = (text: string): CodeBlockSource | null => {
  const head = HEAD.exec(text);
  if (head === null) return null;
  const langOpen = head[0].length - 1;
  const langClose = matchBrace(text, langOpen);
  if (langClose === null) return null;
  const gap = GAP.exec(text.slice(langClose + 1));
  if (gap === null) return null;
  const bodyOpen = langClose + gap[0].length;
  const bodyClose = matchBrace(text, bodyOpen);
  if (bodyClose !== text.length - 1) return null;
  return { macro: head[1] as CodeBlockMacro, lang: text.slice(langOpen + 1, langClose), gap: gap[0].slice(0, -1), body: text.slice(bodyOpen + 1, bodyClose) };
};

export const formatCodeBlock = (code: CodeBlockSource): string => `\\${code.macro}{${code.lang}}${code.gap}{${code.body}}`;

/** Whether the body sits in a raw group (`!{…}`), where `%` is not a comment. */
const isRaw = (code: CodeBlockSource): boolean => code.gap.includes("!");

const unescapedPercents = (text: string): number => {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\\") i += 1;
    else if (text[i] === "%") count += 1;
  }
  return count;
};

const LANGUAGE = /^[\w+#.-]+$/;

/**
 * Why `next` cannot replace `before`, or `null` when it can. A body whose braces do not
 * close where it ends would end the call early; an unescaped `%` that `before` did not
 * have would comment out the rest of its line, which forester reads as part of the call.
 */
export const codeBlockProblem = (before: CodeBlockSource, next: CodeBlockSource): string | null => {
  if (!LANGUAGE.test(next.lang.trim())) return "the language is empty or has characters a language name does not";
  if (matchBrace(`{${next.body}}`, 0) !== next.body.length + 1) return "the braces in the code do not balance (a lone { or } ends the block early)";
  if (!isRaw(next) && unescapedPercents(next.body) > unescapedPercents(before.body)) {
    return String.raw`an unescaped % starts a comment in forester, so the rest of its line would be lost (write \% or use \codeblock{lang}!{…})`;
  }
  return null;
};

/** The body as the page draws it: blank edge lines and the common indent removed (as the renderer does). */
export const shownBody = (body: string): string => normalizeCodeWhitespace(body);

/** The indent every non-blank line of `lines` starts with, as written (spaces or tabs). */
const commonIndent = (lines: readonly string[]): string => {
  const indents = lines.filter((l) => l.trim() !== "").map((l) => /^[ \t]*/.exec(l)![0]);
  return indents.reduce<string | null>((a, b) => (a === null || b.length < a.length ? b : a), null) ?? "";
};

/**
 * `shown`, an edited body as the page draws it, placed back into the layout of
 * `original`, the body it was read from: the same line break after the opening
 * brace, the same indent before each line, and the same closing line. An
 * unchanged body is `original` byte for byte. A body that was on one line and
 * still is stays on one line.
 */
export const placeBody = (original: string, shown: string): string => {
  if (shownBody(original) === shown) return original;
  const lines = original.split("\n");
  if (lines.length === 1 && !shown.includes("\n")) return shown;
  const oneLine = lines.length === 1;
  const opensOnOwnLine = !oneLine && lines[0]!.trim() === "";
  const last = lines.at(-1)!;
  const closesOnOwnLine = !oneLine && last.trim() === "";
  const body = lines.slice(opensOnOwnLine ? 1 : 0, closesOnOwnLine ? lines.length - 1 : lines.length);
  // The indent shownBody took off: common to the same lines it looked at.
  const indent = commonIndent(body);
  const placed = shown.split("\n").map((l) => (l === "" ? l : indent + l)).join("\n");
  // A body that was on one line and now is not opens and closes on lines of its own.
  const head = opensOnOwnLine || oneLine ? "\n" : "";
  let tail = "";
  if (closesOnOwnLine) tail = `\n${last}`;
  else if (oneLine) tail = "\n";
  return head + placed + tail;
};
