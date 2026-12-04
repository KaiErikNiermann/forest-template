/**
 * The rewrites typing makes in a paragraph or list item: Enter splits it at the
 * caret, Backspace at its start merges it into the block before, Tab and Shift+Tab
 * nest and unnest a list item. Like editor.ts, each is byte splices on the original
 * source that keep every byte they do not move, refused when the result would not
 * be what the keys mean; the fuzz test (corpus-edits.ts) re-parses each result.
 */

import { findNode, parentOf, type AstNode, type Range } from "./ast";
import { applySplices, indentAt, move, reindent, reindentSeparator, remove, type EditResult, type Splice } from "./editor";
import { allows, type Schema } from "./schema";

/** What a typing rewrite did, and which node to open after it (its id in the new source). */
export type TypingResult = {
  readonly result: EditResult;
  readonly focus: string | null;
  /** For a merge: where the two texts meet, as an offset in the new source. */
  readonly join?: number;
};

/** The kinds Enter splits and Backspace merges. */
export const TEXT_BLOCKS: ReadonlySet<string> = new Set(["p", "li"]);
const LISTS: ReadonlySet<string> = new Set(["ul", "ol"]);

const refuse = (reason: string): TypingResult => ({ result: { ok: false, reason }, focus: null });
const done = (source: string, splices: readonly Splice[], focus: string | null): TypingResult =>
  ({ result: { ok: true, splices, source: applySplices(source, splices) }, focus });

const lead = (s: string): string => /^\s*/.exec(s)?.[0] ?? "";
const trail = (s: string): string => /\s*$/.exec(s)?.[0] ?? "";

/** The separator a new sibling of `node` takes: the one its neighbours have, when that is only whitespace with a line break, else a line break at its indentation. */
const siblingSeparator = (source: string, siblings: readonly AstNode[], index: number): string => {
  const node = siblings[index]!;
  const indent = indentAt(source, node.range.start);
  const previous = siblings[index - 1];
  const next = siblings[index + 1];
  let sep = "";
  if (previous !== undefined) sep = source.slice(previous.range.end, node.range.start);
  else if (next !== undefined) sep = source.slice(node.range.end, next.range.start);
  return sep.trim() === "" && sep.includes("\n") ? reindentSeparator(sep, indent) : `\n${indent}`;
};

/**
 * Split block `id` at source offset `at`, inside its own text (never inside an
 * element it holds): what is before stays, what is after becomes a new block of the
 * same kind right after it. Each half keeps the block's layout (`\p{…}` on one line,
 * or with its braces on lines of their own); an empty half is written `\p{}`. A cut
 * at white space leaves one space at the end of the first half (`\p{one }`), so
 * Backspace at the start of the second gives the text back as it was.
 */
export const split = (schema: Schema, root: AstNode, source: string, id: string, at: number): TypingResult => {
  const node = findNode(root, id);
  const parent = parentOf(root, id);
  if (node === null || parent === null || node.body === null || !TEXT_BLOCKS.has(node.kind)) return refuse("only a paragraph or list item can be split");
  if (at < node.body.start || at > node.body.end) return refuse("the caret is outside the block's text");
  // A tree written outside the schema (an item straight inside an item) keeps its one stray block, not two.
  if (!allows(schema, parent.kind, node.kind)) return refuse(`${parent.kind} may not hold another ${node.kind}`);
  const inside = node.children.find((c) => c.kind !== "#text" && c.range.start < at && at < c.range.end);
  if (inside !== undefined) return refuse(`the caret is inside ${inside.kind}`);
  const head = source.slice(node.range.start, node.body.start);
  const tail = source.slice(node.body.end, node.range.end);
  const body = source.slice(node.body.start, node.body.end);
  const k = at - node.body.start;
  const left = body.slice(0, k).trimEnd();
  const right = body.slice(k).trimStart();
  // An odd run of backslashes before the caret is an escape (`\\%`) cut in two.
  if (/(?:^|[^\\])(?:\\\\)*\\$/.test(body.slice(0, k))) return refuse("the caret is inside an escape");
  // White space at the cut shows as a space between the halves' words: the first half keeps one, so a merge gives the text back.
  const cut = /\s$/.test(body.slice(0, k)) || /^\s/.test(body.slice(k)) ? " " : "";
  const first = head + (left.trim() === "" ? "" : left + (right.trim() === "" ? "" : cut) + trail(body)) + tail;
  const second = head + (right.trim() === "" ? "" : lead(body) + right) + tail;
  const index = parent.children.indexOf(node);
  const sep = siblingSeparator(source, parent.children, index);
  return done(source, [{ start: node.range.start, end: node.range.end, text: first + sep + second }], `${parent.id}.${index + 1}`);
};

/**
 * Merge block `id` into the sibling before it, of the same kind: its text joins
 * that block's (nothing added between them but the space the block before ends
 * with, as a split leaves it), and the separator between the two goes.
 * Refused when something other than whitespace (a comment) sits between them, or
 * the block before ends with a nested list.
 */
export const merge = (schema: Schema, root: AstNode, source: string, id: string): TypingResult => {
  const node = findNode(root, id);
  const parent = parentOf(root, id);
  if (node === null || parent === null || node.body === null || !TEXT_BLOCKS.has(node.kind)) return refuse("only a paragraph or list item can be merged");
  const index = parent.children.indexOf(node);
  const previous = parent.children[index - 1];
  if (previous?.kind !== node.kind || previous.body === null) return refuse(`there is no ${node.kind} right before this one to join`);
  if (!allows(schema, parent.kind, node.kind)) return refuse(`${parent.kind} may not hold ${node.kind}: the tree is left as written`);
  if (source.slice(previous.range.end, node.range.start).trim() !== "") return refuse("something other than space sits between the two");
  const last = previous.children.at(-1);
  // Text joined after a nested list would show below the list, not after the text it continues.
  if (last !== undefined && LISTS.has(last.kind)) return refuse(`the ${previous.kind} before ends with a list`);
  const before = source.slice(previous.body.start, previous.body.end);
  const after = source.slice(node.body.start, node.body.end);
  const core = after.trim();
  // Spaces before the block's closing line break are its text's (a split's cut), not layout: kept as one, unless nothing joins them.
  const spaced = /^[ \t]+/.test(trail(before)) && core !== "" ? " " : "";
  const left = before.trimEnd() + spaced;
  const head = source.slice(previous.range.start, previous.body.start);
  const close = source.slice(previous.body.end, previous.range.end);
  const joined = (body: string, join: number): TypingResult =>
    ({ ...done(source, [{ start: previous.range.start, end: node.range.end, text: head + body + close }], previous.id), join: previous.range.start + head.length + join });
  // Into an empty block, the text keeps its own layout: Enter at a block's start (which leaves an empty one before it), then Backspace, is no change.
  if (before.trim() === "") return core === "" ? joined("", 0) : joined(after, lead(after).length);
  return joined(left + core + trail(before).replace(/^[ \t]+/, ""), left.length);
};

/**
 * Nest list item `id` under the item before it: into the list that item ends with
 * (numbered or not), else into a new one of this list's kind opened at its end.
 */
export const indent = (schema: Schema, root: AstNode, source: string, id: string): TypingResult => {
  const node = findNode(root, id);
  const list = parentOf(root, id);
  if (node?.kind !== "li" || list === null || !LISTS.has(list.kind)) return refuse("only a list item can be indented");
  const index = list.children.indexOf(node);
  const previous = list.children[index - 1];
  if (previous?.kind !== "li" || previous.body === null) return refuse("the first item of a list cannot be indented");
  const sub = previous.children.at(-1);
  if (sub !== undefined && LISTS.has(sub.kind)) {
    const result = move(schema, root, source, id, sub.id, sub.children.length);
    return { result, focus: result.ok ? `${sub.id}.${sub.children.length}` : null };
  }
  const outer = indentAt(source, previous.range.start);
  const item = reindent(source.slice(node.range.start, node.range.end), indentAt(source, node.range.start), `${outer}    `);
  const text = source.slice(previous.range.start, previous.body.end).trimEnd()
    + `\n${outer}  \\${list.kind}{\n${outer}    ${item}\n${outer}  }\n${outer}`
    + source.slice(previous.body.end, previous.range.end);
  return done(source, [{ start: previous.range.start, end: node.range.end, text }], `${previous.id}.${previous.children.length}.0`);
};

/**
 * The source of `node` with the items `followers` (the ones after it in its list)
 * as the last items of the list it ends with, else of a new one of `list`'s kind
 * opened at its end (as Tab does). At the indentation `node` is written at.
 */
const adopt = (schema: Schema, root: AstNode, source: string, node: AstNode, body: Range, list: AstNode, followers: readonly AstNode[]): string | null => {
  const own = indentAt(source, node.range.start);
  const sub = node.children.at(-1);
  if (sub === undefined || !LISTS.has(sub.kind)) {
    const inner = `${own}    `;
    const items = followers.map((f) => `\n${inner}${reindent(source.slice(f.range.start, f.range.end), indentAt(source, f.range.start), inner)}`).join("");
    return source.slice(node.range.start, body.end).trimEnd() + `\n${own}  \\${list.kind}{${items}\n${own}  }\n${own}` + source.slice(body.end, node.range.end);
  }
  // Each follower placed as a move into the list would place it; they all land after its last item, so their inserts join in order.
  const inserts: Splice[] = [];
  for (const f of followers) {
    const moved = move(schema, root, source, f.id, sub.id, sub.children.length);
    const insert = moved.ok ? moved.splices.find((x) => x.start === x.end) : undefined;
    if (insert === undefined || sub.children.length === 0) return null;
    inserts.push(insert);
  }
  const text = inserts.map((x) => x.text).join("");
  const at = inserts[0]!.start;
  return source.slice(node.range.start, at) + text + source.slice(at, node.range.end);
};

/**
 * Unnest list item `id`: it goes right after the item whose list holds it. The
 * items after it in its list go with it, as its own nested list (after the ones it
 * has, or in a new one), as a word processor does. Only from a list that ends its
 * item: otherwise the text after the list would come before the item, out of order.
 */
export const outdent = (schema: Schema, root: AstNode, source: string, id: string): TypingResult => {
  const node = findNode(root, id);
  const list = parentOf(root, id);
  const owner = list === null ? null : parentOf(root, list.id);
  const outerList = owner === null ? null : parentOf(root, owner.id);
  if (node?.kind !== "li" || list === null || owner?.kind !== "li" || outerList === null || !LISTS.has(outerList.kind)) return refuse("only an item of a nested list can be outdented");
  // Text after the list in its item would then come before the item: the reading order would change.
  if (owner.children.at(-1) !== list) return refuse("the list is followed by more of its item");
  const index = list.children.indexOf(node);
  const followers = list.children.slice(index + 1);
  const at = outerList.children.indexOf(owner) + 1;
  const focus = `${outerList.id}.${at}`;
  if (followers.length === 0 && index > 0) {
    const result = move(schema, root, source, id, outerList.id, at);
    return { result, focus: result.ok ? focus : null };
  }
  const ownerIndent = indentAt(source, owner.range.start);
  let own = source.slice(node.range.start, node.range.end);
  if (followers.length > 0) {
    if (node.body === null) return refuse("the item holds no text to take the items after it into");
    if (list.children.slice(index).some((c, i, all) => i > 0 && source.slice(all[i - 1]!.range.end, c.range.start).trim() !== "")) return refuse("something other than space sits between the items");
    const adopted = adopt(schema, root, source, node, node.body, list, followers);
    if (adopted === null) return refuse("the items after it cannot join the item's list");
    own = adopted;
  }
  const item = reindent(own, indentAt(source, node.range.start), ownerIndent);
  const after = `\n${ownerIndent}${item}`;
  if (index > 0) {
    // The item and those after it leave the list, with the space before the item.
    const cut = { start: list.children[index - 1]!.range.end, end: list.children.at(-1)!.range.end, text: "" };
    return done(source, [cut, { start: owner.range.end, end: owner.range.end, text: after }], focus);
  }
  // The list's only item, or its first with the rest going along: the list goes too, and the item follows its owner.
  // Owner text on its opening line (as Tab leaves `\li{one` when it opens the list): its brace closes on that line again, so Tab then Shift+Tab is no change.
  const kept = source.slice(owner.range.start, list.range.start).trimEnd();
  if (!kept.includes("\n") && owner.body !== null) {
    return done(source, [{ start: owner.range.start, end: owner.range.end, text: kept + source.slice(owner.body.end, owner.range.end) + after }], focus);
  }
  const cut = remove(schema, root, source, list.id);
  if (!cut.ok) return { result: cut, focus: null };
  return done(source, [...cut.splices, { start: owner.range.end, end: owner.range.end, text: after }], focus);
};

/** The kinds that are two columns side by side: `\cols{…}` and `\cols-ratio{ratio}{…}`. */
export const COLUMN_PAIRS: ReadonlySet<string> = new Set(["cols", "cols-ratio"]);

/** The blocks of column `col`, as written, without the line breaks that open and close its braces, at `indent`. */
const columnBlocks = (source: string, col: AstNode, indent: string): string => {
  const body = source.slice(col.body?.start ?? 0, col.body?.end ?? 0);
  const open = /^[ \t]*\n([ \t]*)/.exec(body);
  const close = /\n[ \t]*$/.exec(body);
  return open !== null && close !== null && open[0].length <= close.index
    ? reindent(body.slice(open[0].length, close.index), open[1] ?? "", indent)
    : body.trim();
};

/**
 * Merge the columns of node `id` (a `\cols` block): it is replaced by the blocks
 * of its columns, the first column's and then the second's, each at the
 * indentation `\cols` has, one per line. Nothing is lost or reordered: the
 * page reads the same top to bottom, with the columns' blocks stacked.
 */
export const mergeColumns = (schema: Schema, root: AstNode, source: string, id: string): TypingResult => {
  const node = findNode(root, id);
  const parent = parentOf(root, id);
  if (node === null || parent === null || !COLUMN_PAIRS.has(node.kind)) return refuse("only two columns can be merged");
  const blocks = node.children.flatMap((col) => col.children);
  const stray = blocks.find((b) => !allows(schema, parent.kind, b.kind));
  if (stray !== undefined) return refuse(`${parent.kind} may not contain ${stray.kind}`);
  if (blocks.length === 0) {
    const cut = remove(schema, root, source, id);
    return cut.ok ? done(source, cut.splices, null) : { result: cut, focus: null };
  }
  const indent = indentAt(source, node.range.start);
  const text = node.children.map((col) => columnBlocks(source, col, indent)).filter((t) => t !== "").join(`\n${indent}`);
  return done(source, [{ start: node.range.start, end: node.range.end, text }], id);
};
