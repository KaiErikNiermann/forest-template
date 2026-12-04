# q.uiver, vendored

[q.uiver](https://github.com/varkor/quiver), the commutative diagram editor, at commit
`eee8a987ce91525d24b1928b6e86547cf82df0cb` (2026-02-14), for the dev server's in-page diagram editor. Licence: `LICENSE` (upstream's).

Regenerate with `just quiver-vendor [commit]` (`src/vendor-quiver.sh`); do not edit `src/` by hand.

Changes from upstream, in `patches/`:

- `0001-embed.patch`: imports KaTeX from `./KaTeX/` instead of `/KaTeX/`, so quiver can be served below the site root; sets `window.quiver_ui` and `window.quiver_loaded` so a same-origin page that embeds it can read and write the diagram.
- `0002-no-service-worker.patch`: drops the web app manifest and the Workbox service worker from `index.html`; this copy is embedded in an iframe, never installed.

Left out: `src/tests/` and `src/manifest.json`. KaTeX is not vendored; the dev server serves the notes' own `katex` package at `src/KaTeX/`.
