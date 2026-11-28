/** The dev server's language-server client (scripts/dev-lsp.ts): positions, item mapping, and a real round trip. */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { CompletionItemKind } from "vscode-languageserver-protocol";
import { DevLanguageServer, documentAt, entryOf } from "../dev-lsp";

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

test("a byte offset becomes a UTF-16 position, past non-ASCII and astral characters", () => {
  const src = "é line\n𝔽 \\ref{";
  const offset = bytes(src).length;
  assert.deepEqual(documentAt(bytes(src), offset)?.position, { line: 1, character: String.raw`𝔽 \ref{`.length });
  assert.equal(String.raw`𝔽 \ref{`.length, 8, "the astral 𝔽 counts as two UTF-16 units");
});

test("typed text is spliced in at the offset and the position lands after it", () => {
  const src = "\\p{see }\n";
  const at = documentAt(bytes(src), bytes(String.raw`\p{see `).length, String.raw`\ref{th`);
  assert.equal(at?.text, "\\p{see \\ref{th}\n");
  assert.deepEqual(at?.position, { line: 0, character: String.raw`\p{see \ref{th`.length });
});

test("an offset inside a UTF-8 sequence or outside the file is refused", () => {
  assert.equal(documentAt(bytes("é"), 1), null);
  assert.equal(documentAt(bytes("ab"), 3), null);
  assert.equal(documentAt(bytes("ab"), -1), null);
});

test("an LSP item maps to an entry replacing what its edit covers", () => {
  const entry = entryOf({
    label: "Cantor", kind: CompletionItemKind.Value, detail: "Theorem [thm-1]", labelDetails: { description: "Theorem" },
    textEdit: { range: { start: { line: 2, character: 10 }, end: { line: 2, character: 13 } }, newText: "thm-1" },
  }, { line: 2, character: 13 });
  assert.deepEqual(entry, { label: "Cantor", insertText: "thm-1", replace: 3, kind: "tree", detail: "Theorem [thm-1]", description: "Theorem" });
});

test("the vendored server answers completion and hover over stdio", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(path.join(__dirname, "..", "..", ".scratch", "dev-lsp-"));
  try {
    const forester = path.join(root, "fake-forester");
    writeFileSync(forester, `#!/bin/sh\necho '${JSON.stringify([{ uri: "thm-0001", title: "Cantor", taxon: "Theorem", metas: {} }])}'\n`);
    chmodSync(forester, 0o755);
    mkdirSync(path.join(root, "trees"));
    const tree = path.join(root, "trees", "entry.tree");
    const src = "\\title{Entry}\n\\p{see }\n";
    writeFileSync(tree, src);
    const server = new DevLanguageServer(root, forester);
    try {
      const offset = bytes("\\title{Entry}\n\\p{see ").length;
      const entries = await server.completion(tree, offset, String.raw`\transclude{th`);
      assert.deepEqual(entries?.map((e) => [e.label, e.insertText, e.replace]), [["Cantor", "thm-0001", 2]]);
      const taxa = await server.completion(tree, bytes("\\title{Entry}\n").length, String.raw`\taxon{`);
      assert.equal(taxa?.[0]?.label, "Theorem");
      const hover = await server.hover(tree, 1);
      assert.equal(hover, "", String.raw`\title has no signature to show`);
    } finally {
      server.stop();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
