/*
 * A failed stage's detail, as the build panel shows it. The executor's text
 * (src/build/exec.ts formatStageError) starts with the whole command line
 * and then the tool's stderr, where forester puts its info notices before the
 * error ("Configuration option … is not set"): on a phone the error itself was
 * the last of six wrapped lines. The panel shows a short headline and the
 * diagnostics without the notices; the full text stays in the build log and the
 * headline's tooltip.
 */

export interface FailureView {
  /** One line: "forester build exited 1", or the detail's first line. */
  readonly headline: string;
  /** The diagnostics worth reading, line breaks kept; empty when there are none. */
  readonly body: string;
  /** The detail as the executor wrote it. */
  readonly full: string;
}

const SUBPROCESS = /^subprocess failed \(exit (-?\d+|[A-Z]+)\): (\S+)(?: (\S+))?/;

/** The program and, when it reads as one, its subcommand: `forester build`, `node extract`. */
const program = (cmd: string, next: string | undefined): string => {
  const base = cmd.split("/").at(-1) ?? cmd;
  if (next === undefined || next.startsWith("-")) return base;
  return `${base} ${next.split("/").at(-1) ?? next}`;
};

/** Forester's diagnostics open with "￫ kind[code]"; drop the `info` ones and keep the rest whole. */
const dropNotices = (text: string): string => {
  const blocks = text.split(/\n(?=\s*￫ )/);
  const kept = blocks.filter((b) => !/^\s*￫ info\[/.test(b));
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
};

/**
 * A LaTeX failure's own lines, when the text holds one: forester passes on the whole TeX log (font info,
 * package loads, memory statistics), where the error is a `! message` line with the `l.N` line TeX shows
 * it on and that line's rest under it (TASK-42.2). Kept with the "while running …" line that names the run.
 */
const texExcerpt = (text: string): string | null => {
  const lines = text.split("\n").map((l) => l.replace(/^\t/, ""));
  const bang = lines.findIndex((l) => l.startsWith("! "));
  if (bang === -1) return null;
  const at = lines.findIndex((l, i) => i > bang && i <= bang + 7 && /^l\.\d+ /.test(l));
  const end = at === -1 ? bang : at + (/^\s+\S/.test(lines[at + 1] ?? "") ? 1 : 0);
  const running = lines.find((l) => l.trimStart().startsWith("while running"));
  return [...lines.slice(bang, end + 1), ...(running === undefined ? [] : [running.trim()])].join("\n");
};

export const failureView = (detail: string): FailureView => {
  const [first = "", ...rest] = detail.split("\n");
  const m = SUBPROCESS.exec(first);
  const headline = m === null ? first : `${program(m[2]!, m[3])} exited ${m[1]!}`;
  const body = rest.join("\n");
  return { headline, body: texExcerpt(body) ?? dropNotices(body), full: detail };
};
