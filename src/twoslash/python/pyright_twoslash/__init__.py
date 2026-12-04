"""Mine pyright hover info for a Python snippet as Twoslash hover nodes.

Vendored from the pyright-based miner in the author's web-types demo (py-miner/), which
replaced pytwoslash (twoslash-python 48b77fc): pytwoslash put hovers on the wrong token
and showed declarations instead of inferred types. Changes from that copy: the snippet
comes in on stdin and the nodes go out on stdout (the build runs it as a subprocess),
typer and rich are gone (one dependency, pygls), and tokenizing no longer breaks on an
unfinished fragment.
"""

#: Part of the build's cache key: bump it when the nodes this package emits change.
MINER_VERSION = "1"
