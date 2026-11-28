/*
 * A failed stage's detail, as the build panel shows it. The executor's text
 * (scripts/build/exec.ts formatStageError) starts with the whole command line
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

export const failureView = (detail: string): FailureView => {
  const [first = "", ...rest] = detail.split("\n");
  const m = SUBPROCESS.exec(first);
  const headline = m === null ? first : `${program(m[2]!, m[3])} exited ${m[1]!}`;
  return { headline, body: dropNotices(rest.join("\n")), full: detail };
};
