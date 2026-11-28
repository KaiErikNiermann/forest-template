/*
 * check-css-markup — the third CSS checker, run through semgrep.
 *
 * @eslint/css and stylelint both parse CSS and between them cover the cascade
 * (layers, !important, logical properties, Baseline) and token discipline for
 * colour, radius and shadow. Neither can see across a declaration, and neither
 * sees markup at all. The `principled-css` rule pack does: raw lengths outside
 * the token table, margin-undo selectors, specificity escalation, and the
 * markup-side violations that would show up if this project ever authored
 * class attributes by hand.
 *
 * ADVISORY, and deliberately so — same posture as the math-layout stage. It
 * needs semgrep, which is a Python tool in a pnpm repo and is not in the
 * forester-ci image, so it stands down with a note rather than failing a build
 * that has no way to satisfy it. `pnpm run check` does not run it; run it by
 * hand when working on the stylesheet:
 *
 *     pnpm exec tsx scripts/check-css-markup.ts
 *
 * The rule pack lives outside the repo (it is a personal convention shared
 * across projects), so its absence is also a stand-down, not a failure.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Never the bare system semgrep: the Arch semgrep-bin package has an undeclared
 * dependency and dies on import. Any poetry venv that has it will do — semgrep
 * is a linter, not a library, so it does not need to be this project's own.
 */
const VENV_ROOTS = [
  path.join(os.homedir(), ".cache", "pypoetry", "virtualenvs"),
  path.join(os.homedir(), ".local", "share", "pypoetry", "venvs"),
];

const RULES = path.join(os.homedir(), ".claude", "skills", "principled-css", "rules", "principled-css.yml");
/*
 * theme/css only. The markup-side rules in the pack are all about Tailwind class
 * strings, and this project authors none: every class in the output is written
 * by the OCaml compiler, by scripts/build/render/, or by trees/base-macros.tree.
 * Pointing the pack at the TypeScript produced exactly one finding, and it was
 * `if (!link || !id)` read as a Tailwind `!` modifier.
 */
const TARGETS = ["theme/css"];

function findSemgrep(): string | null {
  const pinned = process.env["SEMGREP_BIN"];
  if (pinned) return fs.existsSync(pinned) ? pinned : null;
  for (const base of VENV_ROOTS) {
    if (!fs.existsSync(base)) continue;
    for (const venv of fs.readdirSync(base)) {
      const bin = path.join(base, venv, "bin", "semgrep");
      if (fs.existsSync(bin)) return bin;
    }
  }
  return null;
}

function main(): void {
  if (!fs.existsSync(RULES)) {
    process.stdout.write(`check-css-markup: no rule pack at ${RULES} — standing down\n`);
    return;
  }
  const semgrep = findSemgrep();
  if (!semgrep) {
    process.stdout.write("check-css-markup: no semgrep in a poetry venv — standing down (set SEMGREP_BIN to pin one)\n");
    return;
  }
  const root = path.resolve(__dirname, "..");
  const result = spawnSync(
    semgrep,
    ["--config", RULES, "--metrics=off", "--no-git-ignore", "--quiet", ...TARGETS.map((t) => path.join(root, t))],
    {
      cwd: root,
      // A hung scan must not hang the gate: fail it instead.
      timeout: 10 * 60_000,
      stdio: "inherit",
      env: {
        ...process.env,
        // The launcher re-execs `pysemgrep` off PATH, which on Arch resolves to
        // the broken system package. Put the venv's bin first so it finds its own.
        PATH: `${path.dirname(semgrep)}${path.delimiter}${process.env["PATH"] ?? ""}`,
        // io_uring is unavailable in some sandboxes; posix always works.
        EIO_BACKEND: "posix",
      },
    },
  );
  process.exitCode = result.status ?? 1;
}

main();
