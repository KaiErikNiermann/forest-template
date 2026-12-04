/**
 * The Python backend: pyright's hovers, mined by a small subprocess.
 *
 * `src/twoslash/python/` (a vendored miner, with its own uv environment) starts
 * `pyright-langserver`, asks it for the hover at every name of the snippet, and prints
 * those as twoslash-protocol hover nodes. They carry the inferred types (`x = [1, 2]`
 * hovers as `list[int]`), at the right offsets. pytwoslash was tried first and dropped:
 * it put hovers on the wrong token and showed declarations instead of inferred types.
 *
 * The environment is optional. Without the miner's interpreter or without pyright on
 * the PATH (as in CI) `run` rejects with the reason, which leaves a plain block and a
 * warning in the build log: it never fails the build. Set the environment up with
 * `just twoslash-python-setup`.
 */

import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";
import type { NodeHover } from "twoslash-protocol";
import type { BackendResult, TwoslashBackend } from "./backend";
import { cleanSpans, firstParagraph } from "./nodes";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const MINER_DIR = path.join(REPO_ROOT, "src", "twoslash", "python");
/** Bump with `MINER_VERSION` in src/twoslash/python/pyright_twoslash/__init__.py. */
const MINER_VERSION = "1";
const DEFAULT_TIMEOUT_MS = 30_000;

export interface PythonOptions {
  /** The miner environment's interpreter; the `TWOSLASH_PYTHON` variable, else `.venv/bin/python` of the miner directory. */
  readonly python?: string;
  /** The language server command, `pyright-langserver` on the PATH by default (`TWOSLASH_PYRIGHT_LANGSERVER`). */
  readonly langserver?: string;
  readonly timeoutMs?: number;
}

type HoverNoPos = Omit<NodeHover, "line" | "character">;

interface RawHover {
  readonly start: number;
  readonly length: number;
  readonly text: string;
  readonly docs: string | null;
}

const isRawHover = (value: unknown): value is RawHover => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v["start"] === "number" && typeof v["length"] === "number" && typeof v["text"] === "string" && (v["docs"] === null || typeof v["docs"] === "string");
};

/** Parse the miner's stdout; anything but an array of hover nodes is a failure of the miner. */
const parseHovers = (stdout: string): RawHover[] => {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed) || !parsed.every(isRawHover)) throw new Error("the Python miner printed something other than hover nodes");
  return parsed;
};

/** The hovers as nodes the renderer places: pyright's hover text is the signature, its first docs paragraph the docs. */
export const toNodes = (code: string, hovers: readonly RawHover[]): BackendResult["nodes"] =>
  cleanSpans(
    code,
    hovers.map((h): HoverNoPos => {
      const docs = h.docs === null ? undefined : firstParagraph(h.docs);
      return { type: "hover", start: h.start, length: h.length, target: "", text: h.text, ...(docs === undefined ? {} : { docs }) };
    }),
  );

const pyrightVersion = (langserver: string): string => {
  // `pyright` sits next to `pyright-langserver` in the same package; the language server itself has no version flag.
  const cli = langserver.replace(/pyright-langserver$/u, "pyright");
  try {
    return execFileSync(cli, ["--version"], { encoding: "utf-8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "pyright unavailable";
  }
};

const runMiner = (python: string, langserver: string, code: string, timeoutMs: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = execFile(
      python,
      ["-m", "pyright_twoslash", "--server", `${langserver} --stdio`],
      { cwd: MINER_DIR, encoding: "utf-8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error === null) resolve(stdout);
        else reject(new Error(`the Python miner failed: ${stderr.trim().split("\n").at(-1) ?? error.message}`));
      },
    );
    child.stdin?.end(code);
  });

export const pythonBackend = (options: PythonOptions = {}): TwoslashBackend => {
  const python = options.python ?? process.env["TWOSLASH_PYTHON"] ?? path.join(MINER_DIR, ".venv", "bin", "python");
  const langserver = options.langserver ?? process.env["TWOSLASH_PYRIGHT_LANGSERVER"] ?? "pyright-langserver";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // Read when the first Python block asks for its cache key, not when the registry is built: a build with none never starts pyright.
  let version: string | undefined;
  return {
    id: "python",
    get version(): string {
      version ??= `${pyrightVersion(langserver)}, miner ${MINER_VERSION}`;
      return version;
    },
    scaffoldVersion: "none",
    langs: ["python", "py"],
    run: async (code): Promise<BackendResult> => {
      if (!existsSync(python)) {
        throw new Error(`the Python Twoslash environment is not set up (no ${python}); run \`just twoslash-python-setup\``);
      }
      const hovers = parseHovers(await runMiner(python, langserver, code, timeoutMs));
      return { code, nodes: toNodes(code, hovers), errors: [] };
    },
  };
};
