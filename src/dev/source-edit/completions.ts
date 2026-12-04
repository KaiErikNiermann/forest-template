/*
 * What the Forester language server completes at a place in a tree file
 * (/__dev/lsp-completion, dev-lsp.ts): the same entries VS Code offers, after
 * typing `insert` at byte `offset`. Used by the text editor's `[[` menu, the
 * frontmatter panel's address fields and the macro form's dynamic arguments.
 */

import type { CompletionEntry } from "@forester/core";
import { headers } from "./views";

/** The entries at `offset` of `file` after `insert`, or why there are none. */
export const completionsAt = async (file: string, offset: number, insert: string): Promise<readonly CompletionEntry[] | string> => {
  try {
    const response = await fetch(`/__dev/lsp-completion?file=${encodeURIComponent(file)}`, {
      method: "POST", headers: headers(true), body: JSON.stringify({ offset, insert }), signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) return (JSON.parse(text) as { reason?: string }).reason ?? `Refused (${response.status}).`;
    return (JSON.parse(text) as { entries: readonly CompletionEntry[] }).entries;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/** The forest's trees, as a link typed at the start of `file` completes. */
export const treeEntries = async (file: string): Promise<readonly CompletionEntry[] | string> => {
  const entries = await completionsAt(file, 0, "[[");
  return typeof entries === "string" ? entries : entries.filter((e) => e.kind === "tree");
};

let listCount = 0;

/** `entries` as a `<datalist>` with an id of its own: each value its insert text, labelled by its documentation. */
export const datalistOf = (entries: readonly CompletionEntry[] | string): HTMLDataListElement => {
  const list = document.createElement("datalist");
  listCount += 1;
  list.id = `dev-completions-${listCount}`;
  for (const e of typeof entries === "string" ? [] : entries) {
    const option = document.createElement("option");
    option.value = e.insertText;
    option.label = e.documentation ?? e.label;
    list.append(option);
  }
  return list;
};
