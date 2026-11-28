/**
 * Setting a section's title and taxon (scripts/build/prose/frontmatter-edit.ts),
 * on forester's own parse: only the argument changes, a missing field is added
 * on its own line after the leading frontmatter (a taxon after the title),
 * an empty value removes the line, values that would break the file are
 * refused, and every result parses and reads back as set.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { walk, type AstNode } from "../prose/ast";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { readField, setField, valueProblem, type Field } from "../prose/frontmatter-edit";
import { forestTaxa } from "../taxa";
import { hasForester, parseWithForester } from "./forester-syntax";

const TREE = String.raw`\title{Old #{x} title}
\import{base-macros}

\p{Body.}

\subtree{
  \title{Inner}
  \p{Inner body.}
}

\subtree{
  \taxon{Note}
  \title{Taxon first}
  \p{x}
}

\subtree{
  \p{No frontmatter.}
}
`;

const parse = (src: string): AstNode => parseWithForester(S, [src], "frontmatter-edit")[0]!;

const subtrees = (root: AstNode): AstNode[] => {
  const found: AstNode[] = [];
  walk(root, (n) => { if (n.kind === "subtree") found.push(n); });
  return found;
};

/** Set and check: the result parses, reads back, and equals `expected` when given. */
const set = (src: string, id: string, field: Field, value: string, expected?: string): string => {
  const root = parse(src);
  const result = setField(S, root, src, id, field, value);
  assert.ok(result.ok, result.ok ? "" : result.reason);
  if (!result.ok) return src;
  if (expected !== undefined) assert.equal(result.source, expected);
  const after = parse(result.source);
  assert.equal(readField(after, result.source, id, field)?.value ?? "", value.trim());
  return result.source;
};

test("a root title changes only inside its braces, and a missing taxon goes on the line after the title", { skip: !hasForester }, () => {
  set(TREE, "r", "title", String.raw`New \em{title}`, TREE.replace("Old #{x} title", String.raw`New \em{title}`));
  set(TREE, "r", "taxon", "Definition", TREE.replace("\\title{Old #{x} title}\n", "\\title{Old #{x} title}\n\\taxon{Definition}\n"));
});

test("in a subtree, fields go at its indentation; an empty value removes the line; the same value writes nothing", { skip: !hasForester }, () => {
  const [inner, taxonFirst, bare] = subtrees(parse(TREE));
  set(TREE, inner!.id, "taxon", "Lemma", TREE.replace("  \\title{Inner}\n", "  \\title{Inner}\n  \\taxon{Lemma}\n"));
  set(TREE, taxonFirst!.id, "taxon", "", TREE.replace("  \\taxon{Note}\n", ""));
  set(TREE, bare!.id, "title", "Fresh", TREE.replace("\\subtree{\n  \\p{No frontmatter.}", "\\subtree{\n  \\title{Fresh}\n  \\p{No frontmatter.}"));
  const same = setField(S, parse(TREE), TREE, inner!.id, "title", "Inner");
  assert.ok(same.ok && same.splices.length === 0);
});

test("values that would break the file are refused before any write", { skip: !hasForester }, () => {
  for (const bad of ["a } b", "a { b", "(open", "50%", "trailing\\", "a ] b"]) {
    assert.notEqual(valueProblem(bad), null, bad);
    const result = setField(S, parse(TREE), TREE, "r", "title", bad);
    assert.equal(result.ok, false, bad);
  }
  for (const good of [String.raw`50\%`, "(paired) [too]", String.raw`\em{x}`, "#{a(b}"]) assert.equal(valueProblem(good), null, good);
  // Not a section: a paragraph's id.
  const root = parse(TREE);
  const p = root.children.find((c) => c.kind === "p")!;
  assert.equal(setField(S, root, TREE, p.id, "title", "x").ok, false);
});

test("newlines in a value are folded onto one line", { skip: !hasForester }, () => {
  const result = setField(S, parse(TREE), TREE, "r", "title", "two\n  lines ");
  assert.ok(result.ok);
  if (result.ok) assert.ok(result.source.startsWith("\\title{two lines}\n"));
});

test("a forest's taxa come most used first, nested trees included, then the defaults nobody uses", async () => {
  const root = mkdtempSync(path.join(__dirname, "..", "..", "..", ".scratch", "taxa-"));
  try {
    mkdirSync(path.join(root, "trees", "sub"), { recursive: true });
    writeFileSync(path.join(root, "trees", "a.tree"), String.raw`\taxon{Note} \taxon{Quiz}`);
    writeFileSync(path.join(root, "trees", "sub", "b.tree"), String.raw`\taxon{Note}`);
    writeFileSync(path.join(root, "trees", "c.txt"), String.raw`\taxon{Ignored}`);
    const taxa = await forestTaxa(root);
    assert.deepEqual(taxa.slice(0, 2), [{ taxon: "Note", uses: 2 }, { taxon: "Quiz", uses: 1 }]);
    assert.ok(taxa.some((t) => t.taxon === "Definition" && t.uses === 0));
    assert.ok(!taxa.some((t) => t.taxon === "Ignored"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
