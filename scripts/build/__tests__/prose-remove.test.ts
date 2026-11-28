/**
 * Deleting a block and undoing it (scripts/build/prose/load.ts planRemove and
 * planSplice, behind /__dev/ast-remove and /__dev/ast-splice), on forester's
 * own parse of a file on disk: every block deletes to a tree forester parses
 * within the schema, its undo splice gives back the original bytes exactly
 * (with multi-byte text before it, since the splices are in bytes), and an
 * undo is refused once the file has changed.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { walk, type AstNode } from "../prose/ast";
import { FOREST_SCHEMA as S } from "../prose/forest-schema";
import { remove } from "../prose/editor";
import { planRemove, planSplice, type MovePlan } from "../prose/load";
import { ruleOf, violations } from "../prose/schema";
import { hasForester, parseWithForester } from "./forester-syntax";

const TREE = String.raw`\title{T}
\import{base-macros}

\p{Café, 𝔸 and #{\alpha} first.}

\ul{
  \li{an item}
  \li{
    \p{a paragraph in an item}
  }
}

\hr

\blockquote{
  \p{quoted}
}

\p{Last.}
`;

const digestOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Apply a write plan to `bytes`, as the dev server's writer does. */
const applied = (bytes: Buffer, plan: MovePlan): Buffer => {
  assert.equal(plan.kind, "write");
  if (plan.kind !== "write") return bytes;
  assert.equal(bytes.subarray(plan.start, plan.end).toString("utf8"), plan.expected);
  return Buffer.concat([bytes.subarray(0, plan.start), Buffer.from(plan.replacement, "utf8"), bytes.subarray(plan.end)]);
};

/** A throwaway forest directory holding `t.tree`, for the plans, which read the file and run forester there. */
const withTree = async (body: (dir: string) => Promise<void>): Promise<void> => {
  const base = path.join(".scratch", "prose-remove");
  mkdirSync(base, { recursive: true });
  const dir = path.resolve(mkdtempSync(path.join(base, "run-")));
  try {
    writeFileSync(path.join(dir, "t.tree"), TREE);
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** The first node of `kind`. */
const first = (root: AstNode, kind: string): AstNode => {
  const found: AstNode[] = [];
  walk(root, (n) => { if (n.kind === kind) found.push(n); });
  assert.ok(found[0], `a ${kind}`);
  return found[0];
};

/** The ids of every node the editor may delete: movable, with a parent. */
const removable = (root: AstNode): string[] => {
  const ids: string[] = [];
  walk(root, (n) => { if (n !== root && ruleOf(S, n.kind).movable) ids.push(n.id); });
  return ids;
};

test("every movable node deletes to a tree within the schema, and its undo gives back the bytes exactly", { skip: !hasForester }, async () => {
  const [root] = parseWithForester(S, [TREE], "prose-remove");
  const ids = removable(root!);
  assert.ok(ids.length >= 8, `found ${ids.length} removable nodes`);
  await withTree(async (dir) => {
    const file = path.join(dir, "t.tree");
    const original = readFileSync(file);
    for (const id of ids) {
      writeFileSync(file, original);
      const { plan, undo } = await planRemove(dir, "t.tree", { digest: digestOf(original), id });
      const after = applied(original, plan);
      assert.ok(undo !== null, id);
      // The rest of the tree still parses, within the rules.
      const [left] = parseWithForester(S, [after.toString("utf8")], "prose-remove");
      assert.deepEqual(violations(S, left!), [], `after deleting ${id}`);
      writeFileSync(file, after);
      const back = await planSplice(dir, "t.tree", { ...undo, digest: digestOf(after) });
      assert.ok(applied(after, back).equals(original), `undo of ${id} restores the file`);
    }
  });
});

test("a delete removes the block with one separator, and nothing else", { skip: !hasForester }, async () => {
  const [root] = parseWithForester(S, [TREE], "prose-remove");
  const hr = first(root!, "hr");
  await withTree(async (dir) => {
    const original = readFileSync(path.join(dir, "t.tree"));
    const { plan } = await planRemove(dir, "t.tree", { digest: digestOf(original), id: hr.id });
    assert.equal(applied(original, plan).toString("utf8"), TREE.replace("\\hr\n\n", ""));
  });
});

test("frontmatter is not deleted, and a delete on a stale digest writes nothing", { skip: !hasForester }, async () => {
  const [root] = parseWithForester(S, [TREE], "prose-remove");
  const title = first(root!, "title");
  await withTree(async (dir) => {
    const original = readFileSync(path.join(dir, "t.tree"));
    const fixed = await planRemove(dir, "t.tree", { digest: digestOf(original), id: title.id });
    assert.equal(fixed.plan.kind, "refused");
    assert.equal(fixed.undo, null);
    const stale = await planRemove(dir, "t.tree", { digest: "0".repeat(64), id: removable(root!)[0]! });
    assert.equal(stale.plan.kind, "stale");
  });
});

test("an undo is refused once the file changed, or when the bytes are not what it expects", async () => {
  await withTree(async (dir) => {
    const bytes = readFileSync(path.join(dir, "t.tree"));
    const at = bytes.indexOf("Last.");
    const ok = await planSplice(dir, "t.tree", { digest: digestOf(bytes), start: at, end: at + 5, expected: "Last.", replacement: "Final." });
    assert.equal(ok.kind, "write");
    assert.equal((await planSplice(dir, "t.tree", { digest: "0".repeat(64), start: at, end: at + 5, expected: "Last.", replacement: "x" })).kind, "stale");
    assert.equal((await planSplice(dir, "t.tree", { digest: digestOf(bytes), start: at, end: at + 5, expected: "Lost.", replacement: "x" })).kind, "refused");
    assert.equal((await planSplice(dir, "t.tree", { digest: digestOf(bytes), start: bytes.length, end: bytes.length + 1, expected: "", replacement: "x" })).kind, "refused");
  });
});

test("a delete keeps the comment above the block: only the block's own line goes", { skip: !hasForester }, () => {
  const src = "\\title{T}\n\n\\p{Keep.}\n\n% a note to self\n% over two lines\n\\p{Gone.}\n\n\\p{After.}\n";
  const [root] = parseWithForester(S, [src], "prose-remove");
  const gone = root!.children.find((c) => c.kind === "p" && src.slice(c.range.start, c.range.end).includes("Gone"))!;
  const result = remove(S, root!, src, gone.id);
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.source, "\\title{T}\n\n\\p{Keep.}\n\n% a note to self\n% over two lines\n\n\\p{After.}\n");
});
