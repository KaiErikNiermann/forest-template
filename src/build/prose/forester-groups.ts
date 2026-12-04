/*
 * Forester's own grouping in markup: outside a raw body (`\infrule!{…}`) and
 * verbatim (`\startverb … \stopverb`), `(…)` and `[…]` group as `{…}` does and
 * must balance, or forester stops with "syntax error, unexpected ')'"; inside
 * math (`#{…}`) they are plain text. A
 * formula edited in a visual editor is TeX, where `I(p` alone is fine, so an
 * editor writing into a non-raw body checks this before it writes
 * (found 2026-11-27: deleting one "(" in a rule failed the whole build).
 */

const OPENS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
const CLOSES = new Set([")", "]", "}"]);

/** Why the closer `c` does not close `top`, the innermost open group (its closer), given the ones further out. */
const misclosed = (c: string, top: string | undefined, outer: readonly string[]): string =>
  // Crossed (`( [ )`) only when a group this closes is open further out; otherwise nothing opened it.
  top !== undefined && outer.includes(c)
    ? `"${c}" where "${top}" closes a group: forester groups (…) and […] as it does {…}, so they must nest`
    : String.raw`an unmatched "${c}": forester groups (…) and […] as it does {…}, so they must balance (write \lparen or \rparen for a lone one)`;

/** Why `text` would not parse as forester markup's groups, or null when every group closes. */
export const unbalancedGroup = (text: string): string | null => {
  // Each open group's closer, and whether it is math (`#{…}`), where ( ) [ ] are plain text.
  const stack: { readonly close: string; readonly math: boolean }[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    // An escaped character (\{, \(, \%) is not a group; a control word's letters are plain.
    if (c === "\\") { i += 1; continue; }
    const inMath = stack.some((g) => g.math);
    if (inMath && c !== "{" && c !== "}") continue;
    const close = OPENS[c];
    if (close !== undefined) { stack.push({ close, math: c === "{" && text[i - 1] === "#" }); continue; }
    if (!CLOSES.has(c)) continue;
    const top = stack.pop();
    if (top?.close !== c) return misclosed(c, top?.close, stack.map((g) => g.close));
  }
  const open = stack.at(-1);
  return open === undefined ? null : `an unclosed group (expecting "${open.close}"): forester groups (…) and […] as it does {…}, so they must balance`;
};
