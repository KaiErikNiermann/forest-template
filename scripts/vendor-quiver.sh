#!/usr/bin/env bash
# Vendor q.uiver (https://github.com/varkor/quiver) into vendor/quiver/ at a pinned
# commit, for the dev server's in-page diagram editor (scripts/dev/source-edit/quiver.ts).
#
# Copies upstream src/ (less its tests), applies vendor/quiver/patches/*.patch and
# records the commit in vendor/quiver/README.md. KaTeX is not vendored: the dev
# server serves the notes' own katex package under vendor/quiver's KaTeX/ path.
#
# Usage: scripts/vendor-quiver.sh [commit]
set -euo pipefail

commit=${1:-eee8a987ce91525d24b1928b6e86547cf82df0cb}
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
dest="$root/vendor/quiver"
mkdir -p "$root/.scratch"
work=$(mktemp -d -p "$root/.scratch" quiver-vendor.XXXXXX)
trap 'rm -rf "$work"' EXIT

git clone --quiet https://github.com/varkor/quiver "$work/quiver"
git -C "$work/quiver" checkout --quiet "$commit"
date=$(git -C "$work/quiver" log -1 --format=%cs)

for patch in "$dest"/patches/*.patch; do
  git -C "$work/quiver" apply --check "$patch"
  git -C "$work/quiver" apply "$patch"
done

rm -rf "$dest/src"
mkdir -p "$dest/src"
rsync -a --exclude tests --exclude manifest.json "$work/quiver/src/" "$dest/src/"
cp "$work/quiver/LICENSE" "$dest/LICENSE"

cat > "$dest/README.md" <<README
# q.uiver, vendored

[q.uiver](https://github.com/varkor/quiver), the commutative diagram editor, at commit
\`$commit\` ($date), for the dev server's in-page diagram editor. Licence: \`LICENSE\` (upstream's).

Regenerate with \`just quiver-vendor [commit]\` (\`scripts/vendor-quiver.sh\`); do not edit \`src/\` by hand.

Changes from upstream, in \`patches/\`:

- \`0001-embed.patch\`: imports KaTeX from \`./KaTeX/\` instead of \`/KaTeX/\`, so quiver can be served below the site root; sets \`window.quiver_ui\` and \`window.quiver_loaded\` so a same-origin page that embeds it can read and write the diagram.
- \`0002-no-service-worker.patch\`: drops the web app manifest and the Workbox service worker from \`index.html\`; this copy is embedded in an iframe, never installed.

Left out: \`src/tests/\` and \`src/manifest.json\`. KaTeX is not vendored; the dev server serves the notes' own \`katex\` package at \`src/KaTeX/\`.
README
echo "vendored quiver $commit ($date) into vendor/quiver" >&2
