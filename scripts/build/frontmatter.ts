/**
 * Brace-aware scanning of a tree file's leading frontmatter region.
 *
 * The dev server writes frontmatter for the author: `/__dev/style` maintains
 * `\meta{style:<id>}{…}` lines, `/__dev/attach` injects
 * `\meta{artifact-file:…}{…}` lines. Both need the same two answers — where does
 * the frontmatter run end, and which lines does an existing command occupy —
 * and both are corrupting if the answer is wrong, because forester treats a
 * `\meta` inside rendered content as a hard error (`structural_command_in_content`).
 *
 * Line-based scanning gets both answers wrong the moment the formatter has
 * reflowed a command's argument across lines, which it does freely:
 *
 *     \meta{style:tbl-17syxjo}{        ← a frontmatter command …
 *       width=86                       ← … but this continuation line is not,
 *     }                                    and neither is this one
 *
 * A scan that stops at the first line failing `FRONTMATTER_CMD` ends the region
 * at `width=86`, so the next insert splices *inside* the open braces; and a
 * lookup that returns a single line index replaces only the opener, orphaning
 * the rest. Both produce a `\meta` nested in content — a build failure, and one
 * that lands in a file the author was not editing.
 *
 * So the region and every command in it are tracked by brace depth: a line is a
 * continuation while depth is positive, whatever it looks like.
 */

import { lineOf, lineStarts, scanSource } from "@forester/core";

/** Commands that may appear in the leading frontmatter run of a tree. */
export const FRONTMATTER_CMD =
  /^\s*\\(title|taxon|date|author|contributor|tag|meta|parent|number|route|uri|display-uri|source-path|import|export|def|put|namespace)\b/;

/**
 * Net brace depth change across one line. `\{`/`\}` are literals rather than
 * delimiters, and `%` starts a comment that runs to end of line — neither
 * contributes depth. (Any `\x` is skipped wholesale, which also steps over the
 * `\` of a command name without special-casing it.)
 */
export const braceDelta = (line: string): number => {
  let delta = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === "\\") { i += 1; continue; }
    if (ch === "%") break;
    if (ch === "{") delta += 1;
    else if (ch === "}") delta -= 1;
  }
  return delta;
};

/** One top-level frontmatter command, as the inclusive line range it occupies. */
export interface FrontmatterCommand {
  /** Line index of the `\command` opener. */
  readonly start: number;
  /** Line index of its last line — equal to `start` for a single-line command. */
  readonly end: number;
}

export interface FrontmatterRegion {
  /** First body line: the exclusive upper bound of the frontmatter run. */
  readonly end: number;
  /** The commands in the run, in source order, each as a full line span. */
  readonly commands: readonly FrontmatterCommand[];
}

/**
 * Scan the leading frontmatter run. Bounded to that run so a `\meta` written
 * later inside a body codeblock or `\startverb` block is never treated as
 * frontmatter.
 *
 * Unbalanced braces in the region (a stray `{` in a verbatim block, say) would
 * otherwise swallow the whole file; on hitting EOF still open, the scan reports
 * the conservative line-based region instead, which at worst declines to see a
 * command — never invents a region reaching into content.
 */
export const scanFrontmatter = (lines: readonly string[]): FrontmatterRegion => {
  const commands: FrontmatterCommand[] = [];
  let depth = 0;
  let openedAt = -1;
  let end = 0;

  for (; end < lines.length; end += 1) {
    const line = lines[end]!;
    if (depth === 0) {
      if (line.trim() === "") continue;
      if (!FRONTMATTER_CMD.test(line)) break;
      openedAt = end;
    }
    depth += braceDelta(line);
    if (depth <= 0) {
      commands.push({ start: openedAt, end });
      depth = 0;
      openedAt = -1;
    }
  }

  // Ran off the end of the file inside an unclosed command: distrust the depth
  // tracking entirely and fall back to the line-based region.
  if (depth > 0) {
    let lineEnd = 0;
    for (; lineEnd < lines.length; lineEnd += 1) {
      const line = lines[lineEnd]!;
      if (line.trim() === "" || FRONTMATTER_CMD.test(line)) continue;
      break;
    }
    return {
      end: lineEnd,
      commands: Array.from({ length: lineEnd }, (_, i) => i)
        .filter((i) => FRONTMATTER_CMD.test(lines[i]!))
        .map((i) => ({ start: i, end: i })),
    };
  }

  return { end, commands };
};

/**
 * The command in `region` whose opener matches `re`, or null. Matching is on the
 * opener line only — a continuation line that happens to look like a command is
 * part of its parent's argument, not a command of its own.
 */
export const findFrontmatterCommand = (
  lines: readonly string[],
  region: FrontmatterRegion,
  re: RegExp,
): FrontmatterCommand | null =>
  region.commands.find((cmd) => re.test(lines[cmd.start]!)) ?? null;

/** As `findFrontmatterCommand`, but the last match rather than the first. */
export const findLastFrontmatterCommand = (
  lines: readonly string[],
  region: FrontmatterRegion,
  re: RegExp,
): FrontmatterCommand | null => {
  for (let i = region.commands.length - 1; i >= 0; i -= 1) {
    const cmd = region.commands[i]!;
    if (re.test(lines[cmd.start]!)) return cmd;
  }
  return null;
};

const ARTIFACT_META = /^\s*\\meta\{artifact-(?:file|note):/;

/**
 * Line index at which to splice a new frontmatter command. Within the region:
 * after the last existing artifact meta (so those stay grouped); else at the end
 * of the region, backing up over trailing blank lines so the line lands after
 * the last command rather than after the gap that follows it. Never inside body
 * content, and never inside another command's braces.
 */
export const frontmatterInsertIndex = (lines: readonly string[]): number => {
  const region = scanFrontmatter(lines);
  const lastArtifact = findLastFrontmatterCommand(lines, region, ARTIFACT_META);
  if (lastArtifact) return lastArtifact.end + 1;
  let idx = region.end;
  while (idx > 0 && lines[idx - 1]!.trim() === "") idx -= 1;
  return idx;
};

export type StyleMetaAction = "inserted" | "replaced" | "removed" | "noop";

/**
 * Insert, replace, or (for an empty `value`) remove the `\meta{style:<id>}{…}`
 * command in `lines`, mutating in place. Replacement and removal span the whole
 * command, so a formatter-reflowed multi-line meta is rewritten as a unit rather
 * than having its opener overwritten and its body left behind as loose text.
 */
export const setStyleMeta = (
  lines: string[],
  styleId: string,
  value: string,
  indent = "",
): { action: StyleMetaAction } => {
  const esc = styleId.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  // eslint-disable-next-line security/detect-non-literal-regexp -- `esc` is regex-escaped above
  const re = new RegExp(String.raw`^\s*\\meta\{style:${esc}\}\s*\{`);
  const existing = findFrontmatterCommand(lines, scanFrontmatter(lines), re);

  if (value === "") {
    if (!existing) return { action: "noop" };
    lines.splice(existing.start, existing.end - existing.start + 1);
    return { action: "removed" };
  }
  const line = `${indent}${String.raw`\meta{style:${styleId}}{${value}}`}`;
  if (existing) {
    lines.splice(existing.start, existing.end - existing.start + 1, line);
    return { action: "replaced" };
  }
  lines.splice(frontmatterInsertIndex(lines), 0, line);
  return { action: "inserted" };
};

/**
 * The body of an inline `\subtree[id]{…}`, as the half-open line range
 * `[start, end)` that a frontmatter command may be spliced into.
 *
 * A tree file holds many trees, and only the outermost one's frontmatter is the
 * *file's*. An inline subtree gets a page of its own, and the renderer resolves
 * its `style:` metas from ITS frontmatter — walking up the ancestor chain of the
 * document being rendered, which on the subtree's own page is rooted at the
 * subtree. A meta written to the enclosing file therefore sits outside that
 * document entirely and is never read (see `/__dev/style` in server.ts).
 *
 * Boundaries come from @forester/core's `scanSource`, the one brace-aware scan of a tree
 * source, rather than a scanner of our own: a second implementation that
 * disagreed about where a subtree ends would splice a `\meta` into content, and
 * forester treats that as a hard error.
 *
 * Null when `id` is not an inline subtree of this file, or when its body does
 * not occupy whole lines of its own — the opener and closer lines are excluded
 * from the range, so a one-line `\subtree[id]{…}` has nowhere to splice.
 */
export const subtreeBodyLines = (
  lines: readonly string[],
  id: string,
): { readonly start: number; readonly end: number } | null => {
  const source = lines.join("\n");
  const owned = scanSource(source, "").spans.filter((s) => s.owner === id);
  if (owned.length === 0) return null;

  const starts = lineStarts(source);
  // `lineOf` is 1-based; the opener's and closer's own lines are excluded, so a
  // splice can never land beside the `{` or `}` that delimit the body.
  const start = lineOf(starts, owned[0]!.start);
  const end = lineOf(starts, owned.at(-1)!.end) - 1;
  return end > start ? { start, end } : null;
};

/** Indentation of the first non-blank line in `lines`, for a spliced command. */
const indentOf = (lines: readonly string[]): string =>
  /^[ \t]*/.exec(lines.find((l) => l.trim() !== "") ?? "")?.[0] ?? "";

/**
 * As {@link setStyleMeta}, but writing into the frontmatter of the inline
 * `\subtree[subtreeId]{…}` within `lines` rather than the file's own.
 *
 * Null when the subtree cannot be located — the caller must report that rather
 * than fall back to the file, which is the silent-wrong-target failure this
 * exists to remove.
 */
export const setStyleMetaInSubtree = (
  lines: string[],
  subtreeId: string,
  styleId: string,
  value: string,
): { action: StyleMetaAction } | null => {
  const body = subtreeBodyLines(lines, subtreeId);
  if (!body) return null;

  const slice = lines.slice(body.start, body.end);
  const result = setStyleMeta(slice, styleId, value, indentOf(slice));
  lines.splice(body.start, body.end - body.start, ...slice);
  return result;
};
