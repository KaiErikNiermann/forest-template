/**
 * A section's other frontmatter, read and rewritten on forester's parse
 * (TASK-1.22): `\date`, `\author`, `\author/literal`, `\contributor`, `\tag`,
 * `\parent`, `\meta{key}{value}`, `\import`, `\export` and `\number`, beside the
 * title and taxon frontmatter-edit.ts handles. Each entry is one fixture of the
 * section; editing one replaces its value argument and nothing else, removing one
 * takes its line, adding one writes a line after the last entry of the same command
 * (else after the section's frontmatter). `\meta{style:…}` belongs to the style UI
 * and is not listed.
 */

import { type AstNode } from "./ast";
import { applySplices, ownLine, type EditResult, type Splice } from "./editor";
import { leadingFixtures, lineAfter, normalise, sectionOf, valueProblem } from "./frontmatter-edit";
import type { Schema } from "./schema";

export const ENTRY_COMMANDS = ["date", "author", "author/literal", "contributor", "tag", "parent", "meta", "import", "export", "number"] as const;
export type EntryCommand = (typeof ENTRY_COMMANDS)[number];
export const isEntryCommand = (value: unknown): value is EntryCommand => (ENTRY_COMMANDS as readonly unknown[]).includes(value);

/** How each command's value is written and offered. */
export interface CommandInfo {
  readonly label: string;
  /** Several may be written (authors, tags); else one per section. */
  readonly many: boolean;
  /** The value names a tree, and completes from the forest's addresses. */
  readonly address: boolean;
}

export const COMMANDS: Readonly<Record<EntryCommand, CommandInfo>> = {
  date: { label: "Date", many: false, address: false },
  author: { label: "Author", many: true, address: true },
  "author/literal": { label: "Author (name)", many: true, address: false },
  contributor: { label: "Contributor", many: true, address: true },
  tag: { label: "Tag", many: true, address: false },
  parent: { label: "Parent", many: false, address: true },
  meta: { label: "Meta", many: true, address: false },
  import: { label: "Import", many: true, address: true },
  export: { label: "Export", many: true, address: true },
  number: { label: "Number", many: false, address: false },
};

export interface Entry {
  /** The fixture's node id. */
  readonly id: string;
  readonly command: EntryCommand;
  /** A meta's key; null for the rest. */
  readonly key: string | null;
  readonly value: string;
  /** The value argument inside its braces. */
  readonly arg: { readonly start: number; readonly end: number };
}

/** Each `{…}` group from `at`, balanced, with `\x` escapes skipped; null at anything but a group or space. */
const groups = (text: string, at: number): { start: number; end: number }[] | null => {
  const out: { start: number; end: number }[] = [];
  let i = at;
  while (i < text.length) {
    if (/\s/.test(text[i]!)) { i += 1; continue; }
    if (text[i] !== "{") return null;
    let depth = 0;
    let j = i;
    for (; j < text.length; j += 1) {
      const c = text[j];
      if (c === "\\") { j += 1; continue; }
      if (c === "{") depth += 1;
      else if (c === "}" && (depth -= 1) === 0) break;
    }
    if (j >= text.length) return null;
    out.push({ start: i + 1, end: j });
    i = j + 1;
  }
  return out;
};

/** The entry `node` writes, or null when it is no entry command or not written as plain braced arguments. */
const entryOf = (node: AstNode, source: string): Entry | null => {
  const text = source.slice(node.range.start, node.range.end);
  const head = /^\\([A-Za-z][\w/-]*)/.exec(text);
  const command = head?.[1];
  if (command === undefined || !isEntryCommand(command)) return null;
  const args = groups(text, head![0].length);
  if (args === null || args.length !== (command === "meta" ? 2 : 1)) return null;
  const value = args.at(-1)!;
  const key = command === "meta" ? text.slice(args[0]!.start, args[0]!.end) : null;
  if (key?.startsWith("style:") === true) return null;
  return { id: node.id, command, key, value: text.slice(value.start, value.end), arg: { start: node.range.start + value.start, end: node.range.start + value.end } };
};

/** The entries of section `id`, in source order; undefined when `id` is no section. */
export const readEntries = (root: AstNode, source: string, id: string): readonly Entry[] | undefined => {
  const section = sectionOf(root, id);
  if (section === null) return undefined;
  return section.children.flatMap((c) => entryOf(c, source) ?? []);
};

const ADDRESS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** ISO 8601 as forester's `\date` reads it: a year, month or day, and after a `T` a time with optional seconds and zone. */
const DAY = /^\d{4}(?:-\d{2}){0,2}$/;
const TIME = /^\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?$/;
const isDate = (value: string): boolean => {
  const [day, time, ...rest] = value.split("T");
  return rest.length === 0 && DAY.test(day ?? "") && (time === undefined || (day!.length === 10 && TIME.test(time)));
};
const META_KEY = /^[A-Za-z][\w:.-]*$/;

/** Why `value` cannot be written as `command`'s value (and `key` as a meta's key), or null. */
export const entryProblem = (command: EntryCommand, value: string, key: string | null = null): string | null => {
  if (COMMANDS[command].address && !ADDRESS.test(value)) return `"${value}" is not a tree address: letters, digits, ".", "_" and "-"`;
  if (command === "date" && !isDate(value)) return `"${value}" is not a date: write it as 2026-11-28, or with a time, 2026-11-28T09:30:00Z`;
  if (command === "meta" && (key === null || !META_KEY.test(key))) return "a meta key is a name: letters, digits, _, :, . and -";
  if (command === "meta" && key!.startsWith("style:")) return "style metas are set from the style panel";
  return valueProblem(value);
};

const refuse = (reason: string): EditResult => ({ ok: false, reason });
const done = (source: string, splices: readonly Splice[]): EditResult => ({ ok: true, splices, source: applySplices(source, splices) });

/** Set entry `entryId` of section `id` to `value` (folded onto one line), or remove its line when `value` is empty. */
export const setEntry = (root: AstNode, source: string, id: string, entryId: string, value: string): EditResult => {
  const entry = readEntries(root, source, id)?.find((e) => e.id === entryId);
  if (entry === undefined) return refuse(`${entryId} is not an entry of ${id}`);
  const next = normalise(value);
  if (next === entry.value) return done(source, []);
  const section = sectionOf(root, id)!;
  const node = section.children.find((c) => c.id === entryId)!;
  if (next === "") return done(source, [{ ...ownLine(source, node.range), text: "" }]);
  const problem = entryProblem(entry.command, next, entry.key);
  return problem === null ? done(source, [{ ...entry.arg, text: next }]) : refuse(problem);
};

/** Add a `command` entry to section `id`: after the last of the same command, else after the frontmatter. */
export const addEntry = (schema: Schema, root: AstNode, source: string, id: string, command: EntryCommand, value: string, key: string | null = null): EditResult => {
  const section = sectionOf(root, id);
  const entries = readEntries(root, source, id);
  if (section === null || entries === undefined) return refuse(`${id} is not a section with frontmatter`);
  const next = normalise(value);
  if (next === "") return refuse("an entry needs a value");
  const problem = entryProblem(command, next, key);
  if (problem !== null) return refuse(problem);
  const same = entries.filter((e) => e.command === command);
  if (!COMMANDS[command].many && same.length > 0) return refuse(`this section has a ${COMMANDS[command].label.toLowerCase()} already: edit it`);
  const text = command === "meta" ? String.raw`\meta{${key!}}{${next}}` : `\\${command}{${next}}`;
  const last = same.at(-1);
  const after = last === undefined ? leadingFixtures(schema, section).at(-1) : section.children.find((c) => c.id === last.id);
  return done(source, [lineAfter(section, source, after, text)]);
};
