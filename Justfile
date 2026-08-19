new *args:
  #!/usr/bin/env sh
  python scripts/create_tree.py "$@"

# Generate reference trees from references.bib. Append-only by default; pass
# `--force` to re-sync existing trees, or `--add <doi|url|id>` to resolve and
# append a new entry (via citation.js) before generating. See `just refs --help`.
refs *args:
  #!/usr/bin/env sh
  pnpm exec tsx scripts/bib-to-tree.ts "$@"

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
