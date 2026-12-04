/**
 * The Forester language server, for the dev server's page editor. Starts the
 * vendored server (vendor/forester-lsp/main.js, from vscode-forester) over stdio on
 * first use, keeps it running, and answers completion and hover at a byte offset of a
 * tree file, so the page offers the same items as VS Code and Neovim.
 *
 * The page knows positions as byte offsets into the file (data-src spans), and may
 * ask about text it has typed but not saved: `insert` is spliced in at the offset and
 * the question asked at its end. LSP positions are UTF-16 (the protocol's default),
 * so offsets are converted through the decoded text.
 *
 * A crashed or missing server is not an editor failure: requests then answer null
 * and the next one starts it again.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { CompletionEntry, EntryKind } from "@forester/core";
import {
  CompletionItemKind,
  createProtocolConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type CompletionItem,
  type CompletionList,
  type Hover,
  type ProtocolConnection,
} from "vscode-languageserver-protocol/node";

const SERVER = path.resolve(__dirname, "..", "vendor", "forester-lsp", "main.js");
/** Completion took well under a second in the LSP tests; a stuck server must not hold the page. */
const REQUEST_TIMEOUT_MS = 5000;

export interface Position {
  readonly line: number;
  readonly character: number;
}

/**
 * The text of `bytes` with `insert` spliced in at byte `offset`, and the UTF-16
 * position just after the insert; null when the offset is outside the file or inside
 * a UTF-8 sequence.
 */
export const documentAt = (bytes: Uint8Array, offset: number, insert = ""): { readonly text: string; readonly position: Position } | null => {
  if (!Number.isInteger(offset) || offset < 0 || offset > bytes.length) return null;
  // A continuation byte (10xxxxxx) at the offset means it splits a character.
  if (offset < bytes.length && (bytes[offset]! & 0xC0) === 0x80) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let before: string;
  let after: string;
  try {
    before = decoder.decode(bytes.subarray(0, offset)) + insert;
    after = decoder.decode(bytes.subarray(offset));
  } catch {
    return null;
  }
  const lineStart = before.lastIndexOf("\n") + 1;
  return { text: before + after, position: { line: before.split("\n").length - 1, character: before.length - lineStart } };
};

const KIND = new Map<number, EntryKind>([[CompletionItemKind.Value, "tree"], [CompletionItemKind.Field, "flag"]]);

/** An LSP item at `position` as the core's neutral entry: what to insert over how many characters before the cursor. */
export const entryOf = (item: CompletionItem, position: Position): CompletionEntry => {
  const edit = item.textEdit !== undefined && "range" in item.textEdit ? item.textEdit : undefined;
  const start = edit?.range.start;
  const replace = start !== undefined && start.line === position.line ? position.character - start.character : 0;
  const documentation = typeof item.documentation === "string" ? item.documentation : item.documentation?.value;
  return {
    label: item.label,
    insertText: edit?.newText ?? item.insertText ?? item.label,
    replace,
    kind: KIND.get(item.kind ?? 0) ?? "value",
    ...(item.detail === undefined ? {} : { detail: item.detail }),
    ...(item.labelDetails?.description === undefined ? {} : { description: item.labelDetails.description }),
    ...(item.filterText === undefined ? {} : { filterText: item.filterText }),
    ...(documentation === undefined ? {} : { documentation }),
    ...(item.sortText === undefined ? {} : { sortText: item.sortText }),
  };
};

const withTimeout = <T>(promise: Promise<T>, what: string): Promise<T> =>
  Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => { reject(new Error(`${what} timed out after ${REQUEST_TIMEOUT_MS} ms`)); }, REQUEST_TIMEOUT_MS).unref())]);

interface Session {
  readonly child: ChildProcessWithoutNullStreams;
  readonly connection: ProtocolConnection;
  readonly ready: Promise<void>;
  /** The text last sent for each open document, and its version. */
  readonly docs: Map<string, { version: number; text: string }>;
}

export class DevLanguageServer {
  private session: Session | null = null;

  constructor(private readonly root: string, private readonly foresterPath = "forester") {}

  /** Whether the vendored server is there to start. */
  get available(): boolean { return existsSync(SERVER); }

  private start(): Session {
    const child = spawn(process.execPath, [SERVER, "--stdio"], { cwd: this.root, stdio: ["pipe", "pipe", "pipe"] });
    const connection = createProtocolConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
    child.stderr.on("data", (chunk: Buffer) => { process.stderr.write(`[forester-lsp] ${chunk.toString()}`); });
    const session: Session = {
      child,
      connection,
      docs: new Map(),
      ready: (async () => {
        connection.listen();
        const rootUri = pathToFileURL(this.root).toString();
        await connection.sendRequest("initialize", {
          processId: process.pid,
          rootUri,
          workspaceFolders: [{ uri: rootUri, name: path.basename(this.root) }],
          capabilities: {},
          initializationOptions: {
            foresterPath: this.foresterPath,
            foresterConfig: existsSync(path.join(this.root, "forest.toml")) ? "forest.toml" : "",
          },
        });
        await connection.sendNotification("initialized", {});
      })(),
    };
    const drop = (): void => {
      if (this.session === session) this.session = null;
      connection.dispose();
    };
    child.once("exit", drop);
    child.once("error", drop);
    return session;
  }

  private async ready(): Promise<Session> {
    this.session ??= this.start();
    const session = this.session;
    await withTimeout(session.ready, "language server start");
    return session;
  }

  /** Send `text` as the document's content, opening it the first time. */
  private sync(session: Session, uri: string, text: string): void {
    const doc = session.docs.get(uri);
    if (doc === undefined) {
      session.docs.set(uri, { version: 1, text });
      void session.connection.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId: "forester", version: 1, text } });
    } else if (doc.text !== text) {
      doc.version += 1;
      doc.text = text;
      void session.connection.sendNotification("textDocument/didChange", { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
    }
  }

  private async ask<T>(method: string, file: string, offset: number, insert: string): Promise<{ result: T | null; position: Position } | null> {
    const at = documentAt(readFileSync(file), offset, insert);
    if (at === null) return null;
    try {
      const session = await this.ready();
      const uri = pathToFileURL(file).toString();
      this.sync(session, uri, at.text);
      const result = await withTimeout(session.connection.sendRequest<T | null>(method, { textDocument: { uri }, position: at.position }), method);
      return { result, position: at.position };
    } catch (error) {
      process.stderr.write(`[forester-lsp] ${method}: ${error instanceof Error ? error.message : String(error)}\n`);
      this.session?.child.kill();
      this.session = null;
      return { result: null, position: at.position };
    }
  }

  /** The completion entries at byte `offset` of `file` after typing `insert`; null for an offset that is not a character boundary. */
  async completion(file: string, offset: number, insert = ""): Promise<readonly CompletionEntry[] | null> {
    const answer = await this.ask<CompletionList | CompletionItem[]>("textDocument/completion", file, offset, insert);
    if (answer === null) return null;
    const items = Array.isArray(answer.result) ? answer.result : answer.result?.items ?? [];
    return items.map((item) => entryOf(item, answer.position));
  }

  /** The hover's Markdown at byte `offset` of `file`, or "" when there is none; null for a bad offset. */
  async hover(file: string, offset: number): Promise<string | null> {
    const answer = await this.ask<Hover>("textDocument/hover", file, offset, "");
    if (answer === null) return null;
    const contents = answer.result?.contents;
    if (contents === undefined) return "";
    if (typeof contents === "string") return contents;
    if (Array.isArray(contents)) return contents.map((c) => (typeof c === "string" ? c : c.value)).join("\n\n");
    return contents.value;
  }

  stop(): void {
    this.session?.child.kill();
    this.session = null;
  }
}
