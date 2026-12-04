/**
 * routes.ts — the dev server's LaTeX copy route and the file check for
 * /__dev/open's `file` form. Kept out of server.ts, which hands in what only
 * it has: the token guard and the span reader.
 *
 *   GET /__dev/latex-copy?src=<span>&display=block|inline[&res=<figure hash>]
 *     → { kind, direct, templated, packages, macros: [{ name, args, def, file,
 *         line, direct, preview }] }
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import * as path from "node:path";
import { buildCopy, type CopyKind } from "./copy";
import { compiledFigure, forestMacroTable, isResourceHash, OPENABLE_NON_TREE } from "./forest";
import { previewHtml } from "./preview";
import { isEditableSourceFile, parseSourceSpan } from "../source-span";

export interface LatexCopyDeps {
  readonly root: string;
  /** Method, peer and token checks; answers the refusal itself and says false. */
  readonly guard: (req: IncomingMessage, res: ServerResponse, method: string) => boolean;
  /** The bytes a span names, or null when it is not an editable span or is out of range. */
  readonly readSpan: (span: string) => string | null;
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
};

/** A file `/__dev/open?file=` may open: an editable tree, or a file that defines a macro KaTeX knows. */
export const isOpenableFile = (file: string): boolean => isEditableSourceFile(file) || OPENABLE_NON_TREE.includes(file);

/** A positive line number from a query value, else null. */
export const lineParam = (value: string | null): number | null => {
  const line = Number(value);
  return value !== null && Number.isSafeInteger(line) && line >= 1 && line <= 10_000_000 ? line : null;
};

/** Absolute path of an openable file under `root`, or null. */
export const openablePath = (root: string, file: string): string | null =>
  isOpenableFile(file) ? path.join(root, file) : null;

/** Serve /__dev/latex-copy; true when the request was this route's. */
export const handleLatexCopy = (deps: LatexCopyDeps, req: IncomingMessage, res: ServerResponse, pathname: string, query: URLSearchParams): boolean => {
  if (pathname !== "/__dev/latex-copy") return false;
  if (!deps.guard(req, res, "GET")) return true;
  const src = query.get("src") ?? "";
  const hash = query.get("res");
  const source = parseSourceSpan(src) === null ? null : deps.readSpan(src);
  if (source === null) { json(res, 400, { reason: "not an editable source span" }); return true; }
  const kind: CopyKind = hash === null ? "formula" : "figure";
  const compiled = hash === null || !isResourceHash(hash) ? null : compiledFigure(deps.root, hash);
  if (kind === "figure" && compiled === null) { json(res, 404, { reason: "the build has no document for this figure (build the forest, then reload)" }); return true; }
  const table = forestMacroTable(deps.root);
  const copy = buildCopy({ kind, source, span: src, display: query.get("display") === "block", ...(compiled === null ? {} : { compiled }), table });
  json(res, 200, {
    kind: copy.kind,
    direct: copy.direct,
    templated: copy.templated,
    packages: copy.packages,
    macros: copy.macros.map(({ macro, direct }) => ({
      name: macro.name, args: macro.args, def: macro.def, file: macro.file, line: macro.line, direct, preview: previewHtml(macro, table),
    })),
  });
  return true;
};
