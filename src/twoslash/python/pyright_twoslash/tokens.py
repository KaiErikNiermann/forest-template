"""Name tokens of a Python source, with offsets in UTF-16 code units.

LSP positions and JavaScript string indices both count UTF-16 code units, so
every offset this module returns is in those units, not in Python characters.
"""

import io
import keyword
import tokenize
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class NameToken:
    """One identifier in the source."""

    name: str
    line: int  # 0-based
    character: int  # UTF-16 column
    start: int  # UTF-16 offset from the start of the file
    length: int  # UTF-16 length


def utf16_len(text: str) -> int:
    """Length of `text` in UTF-16 code units."""
    return len(text.encode("utf-16-le", errors="surrogatepass")) // 2


def _names(source: str) -> list[tokenize.TokenInfo]:
    """The NAME tokens up to where tokenizing stops.

    A fragment may end inside a bracket or an indented block, which makes the tokenizer
    raise at the end of the input: the names read before that are still good.
    """
    found: list[tokenize.TokenInfo] = []
    try:
        for tok in tokenize.generate_tokens(io.StringIO(source).readline):
            if tok.type == tokenize.NAME and not keyword.iskeyword(tok.string):
                found.append(tok)
    except (tokenize.TokenError, SyntaxError):
        pass
    return found


def name_tokens(source: str) -> tuple[NameToken, ...]:
    """Every identifier token, skipping hard keywords (`def`, `for`, ...).

    Soft keywords (`match`, `type`, `_`) are kept; pyright returns no hover for
    them when they act as keywords, and those requests are simply dropped.
    """
    # Lines as the tokenizer reads them (split at "\n" only), so its row numbers index them.
    lines = io.StringIO(source).readlines()
    line_starts = [0]
    for line in lines:
        line_starts.append(line_starts[-1] + utf16_len(line))
    return tuple(
        NameToken(
            name=tok.string,
            line=tok.start[0] - 1,
            character=(col := utf16_len(lines[tok.start[0] - 1][: tok.start[1]])),
            start=line_starts[tok.start[0] - 1] + col,
            length=utf16_len(tok.string),
        )
        for tok in _names(source)
    )
