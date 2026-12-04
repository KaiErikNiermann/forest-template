/**
 * The arena's LaTeX column: a snippet compiled the way forester compiles an
 * `\infrule` figure (forester lib/compiler/LaTeX_pipeline.ml): a `standalone`
 * document with the forest's mathpar preamble, `latex` to DVI in a temporary
 * directory, then `dvisvgm` on the DVI over stdin. Both commands come from
 * forest.toml's `[forest.latex]`, so the arena follows the forest's settings.
 *
 * The preamble is read from a figure forester already compiled
 * (build/resources/*.tex, kept by `forester build --persist-tex`), not rebuilt:
 * it is then exactly what the drawings use, macros and shims included.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, renameSync } from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { parse } from "smol-toml";
import { macrosUsed } from "../build/latex-copy/macros";

const run = promisify(execFile);

export interface LatexCommands {
  readonly compile: readonly string[];
  readonly dvisvgm: readonly string[];
}

const stringList = (value: unknown, what: string): string[] => {
  if (!Array.isArray(value) || !value.every((v): v is string => typeof v === "string")) throw new Error(`forest.toml: ${what} is not a list of strings`);
  return value;
};

/** `[forest.latex]` compile_command and dvisvgm_command from a forest.toml text. */
export const latexCommands = (toml: string): LatexCommands => {
  const forest = (parse(toml) as { forest?: { latex?: Record<string, unknown> } }).forest?.latex ?? {};
  return {
    compile: stringList(forest["compile_command"], "forest.latex.compile_command"),
    dvisvgm: stringList(forest["dvisvgm_command"], "forest.latex.dvisvgm_command"),
  };
};

const MARKER = String.raw`\begin{document}`;

/** The preamble of a document: everything before `\begin{document}`. */
export const preambleOf = (tex: string): string => {
  const at = tex.indexOf(MARKER);
  if (at === -1) throw new Error(String.raw`no \begin{document} in the figure`);
  return tex.slice(0, at);
};

/** The preamble of the first persisted `\infrule` figure under `resources`. */
export const mathparPreamble = (resources: string): string => {
  if (!existsSync(resources)) throw new Error(`${resources} does not exist: run \`just build\` (forester --persist-tex) first`);
  for (const name of readdirSync(resources).filter((n) => n.endsWith(".tex")).sort()) {
    const tex = readFileSync(path.join(resources, name), "utf8");
    if (/\\begin\s*\{mathpar\}/.test(tex)) return preambleOf(tex);
  }
  throw new Error(`no mathpar figure among ${resources}/*.tex: build the forest with forester --persist-tex first`);
};

/** A forest math macro as the editor's table holds it: the body with `#1` placeholders. */
export interface ForestMacro {
  readonly def: string;
  readonly args: number;
}

/**
 * `\providecommand` lines for the forest macros `tex` uses, directly or through
 * another macro. Forester expands these itself before it writes a figure's
 * LaTeX, so a raw cell, which still names them, needs them defined.
 */
export const macroDefinitions = (tex: string, table: Readonly<Record<string, ForestMacro>>): string =>
  macrosUsed(tex, new Map(Object.entries(table)))
    .map(({ name, macro: { def, args } }) => `\\providecommand{\\${name}}${args > 0 ? `[${args}]` : ""}{${def}}\n`)
    .join("");

/** The document forester would compile for a rule whose only cell is `tex`. */
export const documentFor = (preamble: string, tex: string, definitions = ""): string => `${preamble}${definitions}${MARKER}\n\\begin{mathpar}\n${tex}\n\\end{mathpar}\n\\end{document}\n`;

export const hashOf = (...parts: readonly string[]): string => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 16);

export interface LatexOutcome {
  readonly svg: string | null;
  readonly error: string | null;
}

const lastLines = (text: string, n: number): string => text.split("\n").slice(-n).join("\n");

/** Compile one document to SVG text; a failure is an outcome, not a throw. */
export const compileSvg = async (document: string, commands: LatexCommands, scratch: string): Promise<LatexOutcome> => {
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(path.join(scratch, "job-"));
  try {
    writeFileSync(path.join(dir, "job.tex"), document);
    const [latex = "latex", ...latexArgs] = commands.compile;
    try {
      await run(latex, [...latexArgs, "job.tex"], { cwd: dir, maxBuffer: 64 << 20 });
    } catch (error) {
      const log = existsSync(path.join(dir, "job.log")) ? lastLines(readFileSync(path.join(dir, "job.log"), "utf8"), 20) : String(error);
      return { svg: null, error: log };
    }
    const [dvisvgm = "dvisvgm", ...dviArgs] = commands.dvisvgm;
    // forester pipes the DVI to dvisvgm on stdin; with a file argument the same options give the same SVG.
    const withoutStdin = dviArgs.filter((a) => a !== "--stdin");
    const { stdout } = await run(dvisvgm, [...withoutStdin, "job.dvi"], { cwd: dir, maxBuffer: 64 << 20, encoding: "utf8" });
    return { svg: stdout, error: null };
  } catch (error) {
    return { svg: null, error: error instanceof Error ? error.message : String(error) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Compile with an on-disk cache: `<cacheDir>/<hash>.svg` (or `.err` for a failure). */
export const compileCached = async (tex: string, preamble: string, macros: Readonly<Record<string, ForestMacro>>, commands: LatexCommands, cacheDir: string): Promise<{ hash: string } & LatexOutcome> => {
  const document = documentFor(preamble, tex, macroDefinitions(tex, macros));
  const hash = hashOf(document, ...commands.compile, ...commands.dvisvgm);
  const svgFile = path.join(cacheDir, `${hash}.svg`);
  const errFile = path.join(cacheDir, `${hash}.err`);
  mkdirSync(cacheDir, { recursive: true });
  if (existsSync(svgFile)) return { hash, svg: readFileSync(svgFile, "utf8"), error: null };
  if (existsSync(errFile)) return { hash, svg: null, error: readFileSync(errFile, "utf8") };
  const outcome = await compileSvg(document, commands, path.join(cacheDir, "tmp"));
  // Written whole or not at all (temp file, then rename): a run killed mid-write must not leave a truncated entry the cache then serves.
  const [file, text] = outcome.svg === null ? [errFile, outcome.error ?? "unknown error"] : [svgFile, outcome.svg];
  const partial = `${file}.${process.pid}.part`;
  writeFileSync(partial, text);
  renameSync(partial, file);
  return { hash, ...outcome };
};
