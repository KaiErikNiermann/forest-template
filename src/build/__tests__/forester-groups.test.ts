/**
 * Forester's groups in markup (src/build/prose/forester-groups.ts): ( ) [ ] { } must
 * balance outside raw bodies; escapes do not count. Every \infrule and \grammar body in the
 * forest (which forester parses) must pass, or the visual editors would refuse to open them.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { unbalancedGroup } from "../prose/forester-groups";
import { macroBodies } from "../prose/infrule-bodies";

test("balanced groups pass; a lone or crossed ( or [ is named", () => {
  for (const ok of [String.raw`I(p) = \top`, String.raw`f[x](y)`, String.raw`\{ a \}`, String.raw`\( x \)`, "", String.raw`a \\ b`]) {
    assert.equal(unbalancedGroup(ok), null, ok);
  }
  assert.match(unbalancedGroup("Ip) = x") ?? "", /unmatched "\)"/);
  assert.match(unbalancedGroup("[0, 1)") ?? "", /unmatched "\)"/);
  assert.match(unbalancedGroup("{Ip) = x}") ?? "", /unmatched "\)"/, "inside a brace group, still unmatched");
  assert.match(unbalancedGroup("(a [b) c]") ?? "", /"\)" where "\]" closes/, "crossed groups");
  assert.match(unbalancedGroup("I(p = x") ?? "", /unclosed group/);
});

test(String.raw`every non-raw \infrule and \grammar body in the forest passes`, () => {
  const trees = path.join(process.cwd(), "trees");
  let found = 0;
  let written = 0;
  for (const file of readdirSync(trees, { recursive: true }).map(String).filter((f) => f.endsWith(".tree"))) {
    const src = readFileSync(path.join(trees, file), "utf8");
    written += (src.match(/\\(?:infrule|grammar)\{/g) ?? []).length;
    for (const name of ["infrule", "grammar"]) {
      // macroBodies matches \name{…} only, so raw bodies (\name!{…}) are not among them.
      for (const { body } of macroBodies(src, name)) {
        found += 1;
        if (body.trimStart().startsWith(String.raw`\startverb`)) continue;
        assert.equal(unbalancedGroup(body), null, `${file}: ${body.slice(0, 80)}`);
      }
    }
  }
  // Every body written as \infrule{ or \grammar{ was found: not a count of this forest's (109 here, 1 in a new forest).
  assert.equal(found, written, "bodies found by macroBodies vs written in the text");
});

test("inside math, ( ) and [ ] are plain text, as forester reads them; braces still count", () => {
  assert.equal(unbalancedGroup(String.raw`Interval #{[0,1)} and ##{f(x}`), null);
  assert.notEqual(unbalancedGroup(String.raw`#{a} (b`), null);
  assert.notEqual(unbalancedGroup(String.raw`#{a{b}`), null);
});
