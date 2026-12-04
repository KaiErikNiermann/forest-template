"""Ask pyright-langserver for the hover at every name token of a file."""

import asyncio
import logging
import re
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from lsprotocol import types as lsp
from pygls.lsp.client import LanguageClient

from . import MINER_VERSION
from .tokens import NameToken, name_tokens

log = logging.getLogger(__name__)

# Pyright hover markdown: a fenced signature, then optionally `---` and docs.
_FENCE = re.compile(r"^```python\n(?P<sig>.*?)\n```(?:\s*---\s*(?P<docs>.*))?$", re.DOTALL)


@dataclass(frozen=True, slots=True)
class HoverNode:
    """A Twoslash `hover` node (twoslash-protocol `NodeHover`)."""

    target: str
    text: str
    docs: str | None
    line: int
    character: int
    start: int
    length: int
    type: str = "hover"


@dataclass(frozen=True, slots=True)
class Document:
    """The file to mine, read and resolved before any async work starts."""

    text: str
    uri: str
    root_uri: str


def _markdown(contents: lsp.MarkupContent | lsp.MarkedString | Sequence[lsp.MarkedString]) -> str:
    """Normalise the shapes LSP allows for hover contents to one string."""
    match contents:
        case lsp.MarkupContent(value=value) | lsp.MarkedStringWithLanguage(value=value):
            return value
        case str():
            return contents
        case _:
            return "\n\n".join(c if isinstance(c, str) else c.value for c in contents)


def _node(token: NameToken, hover: lsp.Hover | None) -> HoverNode | None:
    markdown = _markdown(hover.contents).strip() if hover else ""
    if not markdown:
        return None
    match_ = _FENCE.match(markdown)
    return HoverNode(
        target=token.name,
        text=match_["sig"] if match_ else markdown,
        docs=((match_["docs"] or "").strip() or None) if match_ else None,
        line=token.line,
        character=token.character,
        start=token.start,
        length=token.length,
    )


def _client() -> LanguageClient:
    client = LanguageClient("pyright-twoslash", MINER_VERSION)

    # Pyright asks the client for settings and to register capabilities before
    # it answers anything; a client that ignores these requests gets no hovers.
    # pygls's `feature` decorator is untyped, hence the ignores.
    @client.feature(lsp.WORKSPACE_CONFIGURATION)  # pyright: ignore[reportUntypedFunctionDecorator]
    def _configuration(params: lsp.ConfigurationParams) -> list[None]:  # pyright: ignore[reportUnusedFunction]
        return [None for _ in params.items]

    @client.feature(lsp.CLIENT_REGISTER_CAPABILITY)  # pyright: ignore[reportUntypedFunctionDecorator]
    def _register(_params: lsp.RegistrationParams) -> None:  # pyright: ignore[reportUnusedFunction]
        return None

    @client.feature(lsp.WINDOW_WORK_DONE_PROGRESS_CREATE)  # pyright: ignore[reportUntypedFunctionDecorator]
    def _progress(_params: lsp.WorkDoneProgressCreateParams) -> None:  # pyright: ignore[reportUnusedFunction]
        return None

    return client


def _initialize_params(root_uri: str) -> lsp.InitializeParams:
    return lsp.InitializeParams(
        capabilities=lsp.ClientCapabilities(
            text_document=lsp.TextDocumentClientCapabilities(
                hover=lsp.HoverClientCapabilities(content_format=[lsp.MarkupKind.Markdown]),
            ),
        ),
        root_uri=root_uri,
        workspace_folders=[lsp.WorkspaceFolder(uri=root_uri, name="snippet")],
    )


async def _mine(doc: Document, server: tuple[str, ...]) -> tuple[HoverNode, ...]:
    client = _client()
    await client.start_io(*server)  # pyright: ignore[reportUnknownMemberType]
    try:
        await client.initialize_async(_initialize_params(doc.root_uri))
        client.initialized(lsp.InitializedParams())
        client.text_document_did_open(
            lsp.DidOpenTextDocumentParams(
                text_document=lsp.TextDocumentItem(
                    uri=doc.uri,
                    language_id="python",
                    version=1,
                    text=doc.text,
                ),
            ),
        )
        tokens = name_tokens(doc.text)
        hovers = await asyncio.gather(
            *(
                client.text_document_hover_async(
                    lsp.HoverParams(
                        text_document=lsp.TextDocumentIdentifier(uri=doc.uri),
                        position=lsp.Position(line=t.line, character=t.character),
                    ),
                )
                for t in tokens
            ),
        )
        nodes = tuple(n for t, h in zip(tokens, hovers, strict=True) if (n := _node(t, h)))
        log.info("hovered %d tokens, %d with info", len(tokens), len(nodes))
        await client.shutdown_async(None)
        client.exit(None)
    finally:
        await client.stop()
    return nodes


def mine(text: str, server: tuple[str, ...]) -> tuple[HoverNode, ...]:
    """Open `text` as a file of a scratch project in a fresh language server and hover every name in it."""
    with tempfile.TemporaryDirectory(prefix="pyright-twoslash-") as scratch:
        root = Path(scratch).resolve()
        doc = Document(text=text, uri=(root / "snippet.py").as_uri(), root_uri=root.as_uri())
        return asyncio.run(_mine(doc, server))
