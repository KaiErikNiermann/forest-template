# theme/dev is its own package (d3, katex, shiki for the page scripts), installed beside the root.

# Install the root and theme/dev packages, as CI does
setup:
  pnpm install --frozen-lockfile
  pnpm --dir theme/dev install --frozen-lockfile

# Create the Python environment of Twoslash mode (about 2 MB: pygls and lsprotocol). The build also needs
# `pyright-langserver` on the PATH (the `pyright` npm package). Without either, Python Twoslash blocks stay plain
# with a warning, as in CI. UV_PROJECT_ENVIRONMENT=<dir> puts the environment elsewhere; then export
# TWOSLASH_PYTHON=<dir>/bin/python for the build.
twoslash-python-setup:
  uv sync --project src/twoslash/python

new *args:
  python src/create_tree.py {{ args }}

# Generate reference trees from references.bib. Append-only by default; pass
# `--force` to re-sync existing trees, or `--add <doi|url|id>` to resolve and
# append a new entry (via citation.js) before generating. See `just refs --help`.
refs *args:
  pnpm exec tsx src/bib-to-tree.ts {{ args }}

# Sync this forest's generic file-set into the copier template repo at <dir>.
# Mirrors the build pipeline, theme, macros and config (see
# src/template-manifest.ts), parameterising personal values. Pass --dry-run
# to preview, e.g. `just sync-template ../forest-template --dry-run`.
sync-template dir *args:
  pnpm exec tsx src/sync-template.ts "{{ dir }}" {{ args }}

serve:
  pnpm run serve

# Serve on this machine's LAN address too, for a phone; open the printed ?lan= URL once there
serve-lan host="":
    #!/usr/bin/env bash
    set -euo pipefail
    host={{ quote(host) }}
    if [ -z "$host" ]; then
        host=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true)
    fi
    [ -n "$host" ] || { echo "no LAN address found; pass one: just serve-lan 192.168.x.y" >&2; exit 1; }
    DEV_LAN_HOST="$host" pnpm run serve

build:
  pnpm run build

watch:
  pnpm run watch

# Use `pnpm run build -- --only <name>` for ad-hoc subsets; the verso/bundle/...
# targets are subsumed by the orchestrator's --only flag.

# The polydiv macros exist twice: tex/polydiv.sty is the canonical, standalone
# package, and erct-latex-preamble.tree carries a verbatim copy because forester
# compiles figures in a temp directory where a repo .sty is not on TeX's search
# path. This diffs the two so the copies cannot silently drift.
polydiv-check:
  #!/usr/bin/env sh
  set -eu
  strip() { sed -e '/^\\endinput$/d' | sed -e :a -e '/^\n*$/{$d;N;};/\n$/ba'; }
  sed -n '/^% ------.* parameters --$/,$p' tex/polydiv.sty | strip > /tmp/polydiv-sty.$$
  sed -n '/^\\makeatletter$/,/^\\makeatother$/p' trees/erct-latex-preamble.tree \
    | sed '1d;$d' | strip > /tmp/polydiv-tree.$$
  if diff -u /tmp/polydiv-sty.$$ /tmp/polydiv-tree.$$; then
    echo "polydiv: tex/polydiv.sty and erct-latex-preamble.tree agree"
  else
    echo "polydiv: COPIES HAVE DRIFTED — reconcile them" >&2
    rm -f /tmp/polydiv-sty.$$ /tmp/polydiv-tree.$$
    exit 1
  fi
  rm -f /tmp/polydiv-sty.$$ /tmp/polydiv-tree.$$

# The infrules environment exists twice, like polydiv: tex/infrules.sty is the
# canonical package and erct-latex-preamble.tree a verbatim copy of what lies
# between its `% >>> infrules` / `% <<< infrules` markers. This diffs the two.
infrules-check:
  #!/usr/bin/env sh
  set -eu
  mkdir -p .scratch
  between() { sed -n '/^% >>> infrules$/,/^% <<< infrules$/p' "$1"; }
  between tex/infrules.sty > .scratch/infrules-sty.txt
  between trees/erct-latex-preamble.tree > .scratch/infrules-tree.txt
  if diff -u .scratch/infrules-sty.txt .scratch/infrules-tree.txt; then
    echo "infrules: tex/infrules.sty and erct-latex-preamble.tree agree"
  else
    echo "infrules: COPIES HAVE DRIFTED — reconcile them" >&2
    exit 1
  fi

# The operator macros exist twice: trees/base-macros.tree defines them for KaTeX
# (\def, often wrapped in \notation), and erct-latex-preamble.tree carries
# \providecommand counterparts so the same names work inside raw !{...} groups,
# which forester passes to LaTeX verbatim. Neither can be derived from the other
# at render time, so this reconciles them. Pass --write to regenerate.
shim-check *args:
  pnpm exec tsx src/latex-shims.ts {{ args }}

# Report handrolled LaTeX that an existing base-macros macro already covers — e.g.
# `#{\mathbb{N}}` where `\N` exists (and carries a \notation hover the handroll
# silently loses). Detection lives in src/build/macro-index.ts, a frozen spec
# mirrored by the VS Code extension. Pass --notation for just the hover-costing
# hits, or --json to write build/macro-check.json.
macro-check *args:
  pnpm exec tsx src/macro-check.ts {{ args }}

# Flag .tree files that share a VS Code local-history bucket. VS Code keys
# local history (and hot-exit backups) by a 32-bit hash of the path with no
# collision handling — microsoft/vscode#334832 — so two colliding trees share
# one Timeline and "Restore Contents" overwrites either with the other's
# content. Pass --list for every pair, --update-baseline to accept new ones.
history-check *args:
  pnpm exec tsx src/check-history-collisions.ts {{ args }}

# Time one formula edit in a reflinked copy of the forest (.scratch/bench-edit):
# build start to publish's end (the page swap) and to exit, per stage. Run it
# under pm for the peak memory; --fresh recopies the forest.

# Time small edits to one tree, from save to page swap, per build stage.
bench-edit tree="0007" runs="3" *args:
  pnpm exec tsx src/bench-edit.ts --tree {{ tree }} --runs {{ runs }} {{ args }}

# Run bench-edit on the LAN exec host (Arch, 8 cores) under pm. The host has no
# system node or TeX: its toolchain lives in /mnt/bench (node, pnpm, the forester
# binary run through a private glibc 2.44, TeX Live, just, a venv with lxml for
# the verso stage) and the checkout in
# /mnt/bench/work/notes, which is replaced by a tar of this working tree on each
# run (no rsync there). The copy of the forest that bench-edit reuses is only
# recopied with `--fresh`, so pass it after editing trees. Refuses to start when
# the host's 1-minute load is above 2, unless force is "force".

# Time small edits on the exec host, from save to page swap, per build stage.
bench-edit-remote tree="0007" runs="3" force="" *args:
    #!/usr/bin/env bash
    set -euo pipefail
    host=appulsauce@10.42.0.184
    dest=/mnt/bench/work/notes
    load=$(ssh "$host" 'cut -d" " -f1 /proc/loadavg')
    if [ -z "{{ force }}" ] && awk -v l="$load" 'BEGIN { exit !(l > 2) }'; then
        echo "exec host load1 is $load (> 2): not starting; pass force=force to override" >&2
        exit 1
    fi
    # Mirrors of what bench-edit never reads: build output, other experiments, dependencies, Lean build trees.
    tar -c --exclude=./node_modules --exclude=./theme/dev/node_modules --exclude=./.git --exclude=./.scratch \
        --exclude=./test-results --exclude=./output/'*' --exclude=./build/'*' --exclude=.lake --exclude=./backlog \
        --exclude=./research --exclude=.mypy_cache --exclude=.ruff_cache --exclude=.playwright-mcp --exclude=./.env --exclude=./LOG.md \
        . \
      | ssh "$host" "mkdir -p $dest && cd $dest && rm -rf src trees vendor && tar -x"
    # The verso fragments are committed output the build reuses without Lean; send them back in.
    tar -c ./build/verso ./output/notes/verso-assets | ssh "$host" "cd $dest && tar -x"
    export_path='export PATH=/mnt/bench/venv/bin:/mnt/bench/bin:/mnt/bench/node/bin:/mnt/bench/texlive/bin/x86_64-linux:$PATH TMPDIR=/mnt/bench/tmp'
    pm run --ssh "$host" -t 40m --idle-kill 15m -- sh -c "$export_path; mkdir -p \$TMPDIR; cd $dest \
      && { cmp -s pnpm-lock.yaml .installed-lock || { pnpm install --frozen-lockfile && pnpm --dir theme/dev install --frozen-lockfile && cp pnpm-lock.yaml .installed-lock; }; } \
      && just bench-edit {{ tree }} {{ runs }} {{ args }}" </dev/null

# Set every formula of the trees into real MathLive (headless Chromium), read it back, and count the kinds of respelling (after a typed edit too); trees are only read. Args: --json OUT, --trees DIR.
probe-mathlive *args:
  pnpm exec tsx src/probe-mathlive-respell.ts {{ args }}

# Random edits to two copies of the forest, one built with forester build
# --incremental and one in full; every output file must be byte-identical after
# each build (src/forester-incremental-check.ts; log in .scratch/incremental-check).

# Check forester's incremental render against the full render with random edits.
check-incremental steps="200" seed="1" forester="forester":
  pnpm exec tsx src/forester-incremental-check.ts --steps {{ steps }} --seed {{ seed }} --forester {{ forester }}

# Which \infrule bodies the page's visual rule editor can open, and why not the rest.
check-infrules dir="trees":
  pnpm exec tsx src/check-infrules.ts {{ dir }}

# Which \grammar bodies the page's visual grammar editor can open, and why not the rest.
check-grammars dir="trees":
  pnpm exec tsx src/check-grammars.ts {{ dir }}

# Re-vendor the official Lean 4 TextMate grammars (the ones the VS Code
# extension ships) from a vscode-lean4 commit into highlight/lean4/, then
# rebuild the theme bundle. Update the commit named in highlight/lean4/README.md.
lean-grammar rev:
  for f in lean4.json lean4-markdown.json; do curl -fsSL "https://raw.githubusercontent.com/leanprover/vscode-lean4/{{ rev }}/vscode-lean4/syntaxes/$f" -o "highlight/lean4/$f"; done
  curl -fsSL "https://raw.githubusercontent.com/leanprover/vscode-lean4/{{ rev }}/LICENSE" -o highlight/lean4/LICENSE
  pnpm run bundle

# Check sampled prose-editor moves on every tree against forester (optional moves per tree, default 25)
prose-corpus per_tree="25":
  pnpm exec tsx src/build/prose/corpus-moves.ts {{ per_tree }}

# Fuzz the page editor's inserts, deletes and title/taxon edits over every tree, checked by forester.
prose-corpus-edits per_tree="12":
  pnpm exec tsx src/build/prose/corpus-edits.ts {{ per_tree }}

# Draw snippets as LaTeX, KaTeX and in the rule editor, measure how they differ, print the worst (page: /__dev/symbol-arena/ on the dev server; needs a built forest for the figure preamble)
symbol-arena *args:
  pnpm exec tsx src/symbol-arena/run.ts {{ args }}

# Compile the standalone LaTeX copy of every formula and figure the built pages carry a source span for, and report how many compile, with the failures by class (needs a current `just build`; trees are only read; compiles under .scratch/latex-copy-check/). Args: --limit N, --only formula|figure, --jobs N, --json OUT, --retry-failed OLD_REPORT
latex-copy-check *args:
  pnpm exec tsx src/latex-copy-check.ts {{ args }}

# Compare the graph edges read from the built XML with the old source scan, per edge type, with examples of each disagreement (needs a built forest at ROOT, default here; --json OUT writes the lists)
graph-edges-compare root="." *args:
  pnpm exec tsx src/graph-edges-compare.ts {{ root }} {{ args }}

# Browser tests of the dev editors, each worker on its own throwaway forest (args go to Playwright, each as given: -g "two words" stays one filter)
[positional-arguments]
e2e *args:
  pnpm exec playwright test -c e2e/playwright.config.ts "$@"

# Render a Markdown spec with Mermaid diagrams (docs/prose-editing.md) as one self-contained HTML page beside it: ELK layouts in the board Graph view's style, zoomable (src/spec-html.ts)
spec-html file="docs/prose-editing.md":
  pnpm exec tsx src/spec-html.ts "{{ file }}"

# Delete the e2e forests and results that runs left behind (a worker keeps its forest only when a test failed on it; a killed run keeps all of them)
e2e-clean:
  rm -rf .scratch/e2e/forests
  find .scratch/e2e -mindepth 1 -maxdepth 1 -type d -not -name forests -exec rm -rf {} +

# Record (or re-record, after a layout change) the stored replays e2e/specs/replays.spec.ts runs, one per engine, into e2e/replays/
e2e-record-replays:
  RECORD_REPLAYS=1 pnpm exec playwright test -c e2e/playwright.config.ts e2e/specs/replays.spec.ts

# Fuzz the paragraph editor with Bombadil on a throwaway forest, then check every tree parses (time limit, e.g. 5m)
fuzz-bombadil limit="5m":
  e2e/fuzz/bombadil.sh {{ limit }}

# Generated command sequences over the paragraph editor (fast-check, shrinks failures; E2E_SEED sets the seed).
# The fuzz recipes have forest folders and ports of their own, so they run beside each other and the suite.
fuzz-fastcheck runs="10" *args:
  E2E_RUN=fastcheck E2E_PORT_BASE=14500 FUZZ_RUNS={{ runs }} pnpm exec playwright test -c e2e/playwright.config.ts e2e/specs/generated.spec.ts {{ args }}

# Check the editor's laws (split then merge changes nothing, edits commute, fast typing ends where slow typing does, ...) after RUNS random prefixes
fuzz-laws runs="10" *args:
  E2E_RUN=laws E2E_PORT_BASE=14600 LAW_RUNS={{ runs }} pnpm exec playwright test -c e2e/playwright.config.ts e2e/specs/laws.spec.ts {{ args }}

# Check one list's editing against a reference model (keys in an open item; the page must show the model's list) over RUNS sequences
fuzz-model runs="10" *args:
  E2E_RUN=model E2E_PORT_BASE=14700 MODEL_RUNS={{ runs }} pnpm exec playwright test -c e2e/playwright.config.ts e2e/specs/model.spec.ts {{ args }}

# --- Backlog board ---
#
# Tasks live in backlog/ (gitignored: local planning, not shared). The board is a fork of Backlog.md
# that adds a Graph view; it serves this project on port 6426 so it can run beside other projects'
# boards on the default 6420.

# Checkout of the Backlog.md fork that adds a Graph view to the web board (override: BACKLOG_BOARD_DIR)
board_dir := env("BACKLOG_BOARD_DIR", home_directory() / "Projects/ext-projects/Backlog.md")

# Build the board fork (needs bun 1.4.4); run again after pulling or editing the fork
board-build:
    cd {{ board_dir }} && bun install --frozen-lockfile --ignore-scripts && bun src/build.ts

# Open this project's Backlog board (LAN host + printed ?token= URL; `just board 6426 127.0.0.1` stays local)
board port="6426" host=env("BACKLOG_BOARD_HOST", ""):
    #!/usr/bin/env bash
    set -euo pipefail
    # On a non-loopback address the server refuses every request without a session token: open the
    # `?token=` URL it prints once per browser (it sets a cookie), or send `Authorization: Bearer
    # <token>`. The token is random per start; BACKLOG_BROWSER_TOKEN (16+ characters) keeps it across
    # restarts. Anyone who holds it can edit tasks, so treat the URL as a password.
    test -x {{ board_dir }}/dist/backlog || { echo "no build in {{ board_dir }}: run just board-build (or set BACKLOG_BOARD_DIR)" >&2; exit 1; }
    test -f backlog/config.yml || { echo "no backlog/ here: run {{ board_dir }}/dist/backlog init" >&2; exit 1; }
    host={{ quote(host) }}
    if [ -z "$host" ]; then
        # The source address of the default route, i.e. this machine's LAN address.
        host=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true)
        host=${host:-127.0.0.1}
    fi
    echo "board on http://$host:{{ port }} (open the ?token= URL printed below unless the host is 127.0.0.1)" >&2
    exec {{ board_dir }}/dist/backlog browser --port {{ port }} --host "$host" --no-open


# Re-vendor q.uiver into vendor/quiver at a commit (default: the pinned one), applying vendor/quiver/patches
quiver-vendor *commit:
    src/vendor-quiver.sh {{ commit }}

# Re-vendor @forester/core and the language server from vscode-forester (default ../../vscode-extensions/vscode-forester)
vendor-forester *args:
    pnpm exec tsx src/vendor-forester.ts {{ args }}

# Re-vendor @appulsauce/snap-guides (the flow board's snapping) from ../../web-tooling/snap-guides
[positional-arguments]
vendor-snap-guides *args:
    pnpm exec tsx src/vendor-web-tooling.ts snap-guides "$@"

# Re-vendor @appulsauce/page-replay (the dev panel's perf HUD and recorder) from ../../web-tooling/page-replay
[positional-arguments]
vendor-page-replay *args:
    pnpm exec tsx src/vendor-web-tooling.ts page-replay "$@"

# Render every formula of the built forest with two KaTeX versions and classify the differences (e.g. `just katex-diff 0.16.47 0.19.1`; with a git revision as third argument it also photographs every formula under that revision's theme/style.css and the current one; writes .scratch/katex-diff/)
katex-diff old new rev="":
  pnpm exec tsx src/katex-diff/run.ts {{ old }} {{ new }} {{ rev }}
