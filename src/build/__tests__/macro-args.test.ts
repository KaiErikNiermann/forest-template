/**
 * Macros inserted and edited through their signature's form
 * (src/build/prose/macro-args.ts, insertions.ts, load.ts readMacroArgs and
 * planMacroArgs): which macros the palette offers, how each argument kind is
 * checked, the call written, and a call's arguments read and rewritten on
 * forester's own parse of a file in a throwaway forest with its own macros.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { parseMacroSigs, parseSigLine, type Param } from "@forester/core";
import { walk, type AstNode } from "../prose/ast";
import { forestSchema } from "../prose/forest-schema";
import { INSERTABLES, insertionsAt, planInsertion } from "../prose/insertions";
import { readMacroArgs, planMacroArgs, loadView, type MovePlan } from "../prose/load";
import { argProblem, argValues, macroCall, macroInsertables } from "../prose/macro-args";
import { hasForester, parseWithForester } from "./forester-syntax";

const skip = !hasForester;

const MACROS = [
  String.raw`%! sig \demo(kind: note|warn, target: @tree-id, size?: number, body: content) : block`,
  String.raw`\def\demo[kind][target][size][body]{\body}`,
  String.raw`%! sig \fig(opts: flags{mode: image|code, width?: number}) : block`,
  String.raw`\def\fig[opts]{}`,
  String.raw`%! sig \badge(label: content) : inline`,
  String.raw`%! sig \hr() : block`,
  String.raw`%! sig \codeblock(lang: @language, body: content) : block`,
  String.raw`%! sig \pair(ratio: opaque, body: content) : block half{2}`,
].join("\n");

const SIGS = parseMacroSigs(MACROS);
const SCHEMA = forestSchema(MACROS);
const CATALOGUE = [...INSERTABLES, ...macroInsertables(SIGS, INSERTABLES)];
const paramsOf = (name: string): readonly Param[] => SIGS.get(`\\${name}`)!.params;

test("the palette offers block macros with parameters, not inline ones, not ones without arguments, not hand-made ones, not ones built of particular children", () => {
  const offered = macroInsertables(SIGS, INSERTABLES).map((i) => i.name);
  assert.deepEqual(offered, ["demo", "fig"]);
  const demo = macroInsertables(SIGS, INSERTABLES)[0]!;
  assert.equal(demo.takes, "args");
  assert.equal(demo.label, "Demo");
  assert.equal(demo.params?.length, 4);
});

test("each argument kind is checked: enum, tree address, number, flags, balanced braces", () => {
  const [kind, target, size, body] = paramsOf("demo") as [Param, Param, Param, Param];
  assert.equal(argProblem(kind, "note"), null);
  assert.match(argProblem(kind, "info") ?? "", /one of note, warn/);
  assert.equal(argProblem(target, "0001"), null);
  assert.match(argProblem(target, "") ?? "", /needed/);
  assert.match(argProblem(target, "a b") ?? "", /tree address/);
  // Optional: empty is fine, anything else must be a number.
  assert.equal(argProblem(size, ""), null);
  assert.equal(argProblem(size, "12.5"), null);
  assert.match(argProblem(size, "big") ?? "", /a number/);
  assert.equal(argProblem(body, String.raw`Some \em{text}, \{ escaped.`), null);
  assert.match(argProblem(body, "an { open") ?? "", /braces do not balance/);
  assert.match(argProblem(body, "a } closed") ?? "", /braces do not balance/);
  const [opts] = paramsOf("fig") as [Param];
  assert.equal(argProblem(opts, "image width=3"), null);
  assert.match(argProblem(opts, "width=3") ?? "", /mode is needed/);
  assert.match(argProblem(opts, "video") ?? "", /unknown mode/);
});

test("the call puts each argument in its braces, an empty optional one as {}", () => {
  assert.equal(macroCall("demo", paramsOf("demo"), ["note", " 0001 ", "", "Body"]), String.raw`\demo{note}{0001}{}{Body}`);
});

const TREE = String.raw`\title{T}

\p{Before.}

\demo{note}{0001}{}{Some \em{text}.}

\p{After.}
`;

/** A throwaway forest with MACROS as its base-macros.tree and TREE as t.tree. */
const withForest = async (body: (dir: string) => Promise<void>): Promise<void> => {
  const base = path.join(".scratch", "macro-args");
  mkdirSync(base, { recursive: true });
  const dir = path.resolve(mkdtempSync(path.join(base, "run-")));
  try {
    mkdirSync(path.join(dir, "trees"));
    writeFileSync(path.join(dir, "trees", "base-macros.tree"), MACROS);
    writeFileSync(path.join(dir, "t.tree"), TREE);
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const nodeOf = (root: AstNode, kind: string): AstNode => {
  let found: AstNode | undefined;
  walk(root, (n) => { found ??= n.kind === kind ? n : undefined; });
  assert.ok(found, kind);
  return found;
};

/** `plan` applied to the file, as the dev server's writer does (all of TREE is ASCII, so bytes are characters). */
const apply = (source: string, plan: MovePlan): string => {
  assert.equal(plan.kind, "write", JSON.stringify(plan));
  if (plan.kind !== "write") return source;
  assert.equal(source.slice(plan.start, plan.end), plan.expected);
  return source.slice(0, plan.start) + plan.replacement + source.slice(plan.end);
};

test("a call's arguments are read in order, and an argument left off reads as empty", { skip }, () => {
  const source = String.raw`\demo{note}{0001}{Body}` + "\n";
  const [root] = parseWithForester(SCHEMA, [source], "macro-args");
  const node = nodeOf(root!, "demo");
  assert.deepEqual(argValues(source, node, 4), ["note", "0001", "Body", ""]);
  const square = String.raw`\demo[x]{warn}!{raw {b}}` + "\n";
  const [r2] = parseWithForester(SCHEMA, [square], "macro-args");
  assert.deepEqual(argValues(square, nodeOf(r2!, "demo"), 2), ["warn", "raw {b}"]);
});

test("the dev server reads a call's arguments and rewrites each inside its own braces", { skip }, async () => {
  await withForest(async (dir) => {
    const view = await loadView(dir, "t.tree");
    const id = view.root.children.find((c) => c.kind === "demo")!.id;
    const read = await readMacroArgs(dir, "t.tree", id, view.digest);
    assert.ok(!("reason" in read), JSON.stringify(read));
    assert.deepEqual(read.values, ["note", "0001", "", String.raw`Some \em{text}.`]);
    const plan = await planMacroArgs(dir, "t.tree", { digest: view.digest, id, values: ["warn", "0002", "3", "New body"] });
    assert.equal(apply(TREE, plan), TREE.replace(String.raw`\demo{note}{0001}{}{Some \em{text}.}`, String.raw`\demo{warn}{0002}{3}{New body}`));
    // A bad value writes nothing, and says which argument and why.
    const bad = await planMacroArgs(dir, "t.tree", { digest: view.digest, id, values: ["info", "0002", "", "x"] });
    assert.deepEqual(bad, { kind: "refused", reason: "kind: one of note, warn" });
    assert.equal(readFileSync(path.join(dir, "t.tree"), "utf8"), TREE);
    // A stale page is refused.
    assert.deepEqual(await planMacroArgs(dir, "t.tree", { digest: "old", id, values: ["warn", "0002", "", "x"] }), { kind: "stale" });
  });
});

test("an argument the call left off is added after the last one written", { skip }, async () => {
  await withForest(async (dir) => {
    const short = TREE.replace(String.raw`\demo{note}{0001}{}{Some \em{text}.}`, String.raw`\demo{note}{0001}`);
    writeFileSync(path.join(dir, "t.tree"), short);
    const view = await loadView(dir, "t.tree");
    const id = view.root.children.find((c) => c.kind === "demo")!.id;
    const plan = await planMacroArgs(dir, "t.tree", { digest: view.digest, id, values: ["note", "0001", "", "Body"] });
    assert.equal(apply(short, plan), short.replace(String.raw`\demo{note}{0001}`, String.raw`\demo{note}{0001}{}{Body}`));
  });
});

test("a macro is offered by the palette where a block may go, and inserted only with valid arguments", { skip }, () => {
  const [root] = parseWithForester(SCHEMA, [TREE], "macro-args");
  const before = root!.children.find((c) => c.kind === "p")!;
  const offers = insertionsAt(SCHEMA, root!, TREE, before.id, ["after"], CATALOGUE);
  const demo = offers.find((o) => o.name === "demo");
  assert.ok(demo !== undefined);
  assert.equal(demo.takes, "args");
  assert.equal(demo.params?.length, 4);
  const planned = planInsertion(SCHEMA, root!, TREE, before.id, "demo", "after", undefined, ["warn", "0003", "", "Hi"], CATALOGUE);
  assert.ok(planned.result.ok, JSON.stringify(planned.result));
  if (planned.result.ok) assert.ok(planned.result.source.includes(String.raw`\demo{warn}{0003}{}{Hi}`));
  const refused = planInsertion(SCHEMA, root!, TREE, before.id, "demo", "after", undefined, ["warn", "", "", "Hi"], CATALOGUE);
  assert.deepEqual(refused.result, { ok: false, reason: String.raw`\demo: target: needed` });
  const none = planInsertion(SCHEMA, root!, TREE, before.id, "demo", "after", undefined, undefined, CATALOGUE);
  assert.deepEqual(none.result, { ok: false, reason: String.raw`\demo needs its arguments` });
});

test("a signature line with a role still parses its parameters as before", () => {
  assert.equal(parseSigLine(String.raw`%! sig \demo(kind: note|warn) : block`)?.params[0]?.name, "kind");
});
