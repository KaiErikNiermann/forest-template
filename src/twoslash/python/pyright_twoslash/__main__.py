"""Command line: read a Python snippet on stdin, write Twoslash hover nodes as JSON on stdout."""

import argparse
import json
import logging
import shlex
import sys
from dataclasses import asdict

from . import MINER_VERSION
from .hover import mine

log = logging.getLogger(__name__)


def main(argv: list[str] | None = None) -> int:
    """Hover every name of the snippet with pyright; exit 0 with the nodes, 1 with the reason on stderr."""
    parser = argparse.ArgumentParser(prog="pyright_twoslash", description=__doc__)
    parser.add_argument("--server", default="pyright-langserver --stdio", help="language server command (LSP on stdio)")
    parser.add_argument("--version", action="version", version=MINER_VERSION)
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.INFO if args.verbose else logging.WARNING, format="%(message)s", stream=sys.stderr
    )
    # pygls logs every JSON-RPC message at INFO; keep -v about this tool.
    logging.getLogger("pygls").setLevel(logging.ERROR)
    try:
        nodes = mine(sys.stdin.read(), tuple(shlex.split(args.server)))
    except Exception:
        log.exception("mining failed")
        return 1
    sys.stdout.write(json.dumps([asdict(n) for n in nodes]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
