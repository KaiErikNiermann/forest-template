/**
 * The grammar editor draws ::= from DEFEQ (scripts/dev/source-edit/defeq.ts);
 * the drawing sets it with \bnfdefeq in the grammar preamble
 * (trees/erct-latex-preamble.tree). Both must place the dots alike.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFEQ } from "../dev/source-edit/defeq";

test(String.raw`the editor's ::= and the preamble's \bnfdefeq use the same numbers`, () => {
  const preamble = readFileSync("trees/erct-latex-preamble.tree", "utf8");
  const em = (pattern: RegExp): number => {
    const m = pattern.exec(preamble);
    assert.ok(m?.[1] !== undefined, `${String(pattern)} in the grammar preamble`);
    return Number(m[1]);
  };
  assert.deepEqual(
    {
      top: em(/\\rlap\{\\bnfdot\{([\d.]+)em\}\}/),
      bottom: em(/\\rlap\{\\bnfdot\{[\d.]+em\}\}\\bnfdot\{([\d.]+)em\}/),
      dot: em(/\\makebox\[([\d.]+)em\]\{\$\.\$\}/),
      between: em(/\\bnfdotpair\\kern([\d.]+)em\\bnfdotpair/),
      before: em(/\\bnfdotpair\\kern[\d.]+em\\bnfdotpair\\kern([\d.]+)em\{=\}/),
    },
    { ...DEFEQ },
  );
});
