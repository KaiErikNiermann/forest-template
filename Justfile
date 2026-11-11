new *args:
  python scripts/create_tree.py {{ args }}

# Generate reference trees from references.bib. Append-only by default; pass
# `--force` to re-sync existing trees, or `--add <doi|url|id>` to resolve and
# append a new entry (via citation.js) before generating. See `just refs --help`.
refs *args:
  pnpm exec tsx scripts/bib-to-tree.ts {{ args }}

# Sync this forest's generic file-set into the copier template repo at <dir>.
# Mirrors the build pipeline, theme, macros and config (see
# scripts/template-manifest.ts), parameterising personal values. Pass --dry-run
# to preview, e.g. `just sync-template ../forest-template --dry-run`.
sync-template dir *args:
  pnpm exec tsx scripts/sync-template.ts "{{ dir }}" {{ args }}

serve:
  pnpm run serve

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

# The operator macros exist twice: trees/base-macros.tree defines them for KaTeX
# (\def, often wrapped in \notation), and erct-latex-preamble.tree carries
# \providecommand counterparts so the same names work inside raw !{...} groups,
# which forester passes to LaTeX verbatim. Neither can be derived from the other
# at render time, so this reconciles them. Pass --write to regenerate.
shim-check *args:
  pnpm exec tsx scripts/latex-shims.ts {{ args }}

# Report handrolled LaTeX that an existing base-macros macro already covers — e.g.
# `#{\mathbb{N}}` where `\N` exists (and carries a \notation hover the handroll
# silently loses). Detection lives in scripts/build/macro-index.ts, a frozen spec
# mirrored by the VS Code extension. Pass --notation for just the hover-costing
# hits, or --json to write build/macro-check.json.
macro-check *args:
  pnpm exec tsx scripts/macro-check.ts {{ args }}

# Flag .tree files that share a VS Code local-history bucket. VS Code keys
# local history (and hot-exit backups) by a 32-bit hash of the path with no
# collision handling — microsoft/vscode#334832 — so two colliding trees share
# one Timeline and "Restore Contents" overwrites either with the other's
# content. Pass --list for every pair, --update-baseline to accept new ones.
history-check *args:
  pnpm exec tsx scripts/check-history-collisions.ts {{ args }}
