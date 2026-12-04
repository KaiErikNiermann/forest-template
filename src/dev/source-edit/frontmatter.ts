/*
 * A section's other frontmatter, edited under its heading while the heading's
 * title and taxon are (TASK-1.22; heading.ts opens it): one row per entry
 * (\date, \author, \tag, \meta{key}, \import, …), each a field holding the
 * value as written, with a remove button; a plus button offers the commands to
 * add. Enter or leaving a changed field writes it (empty removes the entry);
 * Escape in a new, empty row drops the row. Address-valued fields (authors,
 * parents, imports) complete from the forest's trees, the language server's
 * link list. Each write goes through /__dev/frontmatter-entry, which checks the
 * result with forester; the panel then reads the entries again, since a write
 * moves the ids of those after it.
 */

import { normalise } from "../../build/prose/frontmatter-edit";
import { COMMANDS, ENTRY_COMMANDS, type Entry, type EntryCommand } from "../../build/prose/frontmatter-entries";
import { glyph } from "../icons";
import type { SpanEdit } from "../../build/source-span";
import type { ViewFile } from "../../build/prose/view";
import { markStale } from "./blocks";
import { addStyles, errorBox, shiftPageSpans } from "./core";
import { datalistOf, treeEntries } from "./completions";
import { createPrefixMenu, type PrefixMenu } from "./prefix";
import { postDev, setView } from "./views";

/** Where focus goes after a write: the row at an index, or the last entry of a command just added. */
type Focus = { readonly row: number } | { readonly last: EntryCommand };

/** The index of the last entry of `command` in `entries`, or -1. */
const lastIndexOf = (entries: readonly Entry[], command: EntryCommand): number => {
  for (let i = entries.length - 1; i >= 0; i -= 1) if (entries[i]!.command === command) return i;
  return -1;
};

export interface EntriesTarget {
  readonly where: { readonly file: string } | { readonly tree: string };
  /** The file the entries are in, as the frontmatter read answered. */
  readonly file: string;
  /** The section: "r", or an inline subtree's node id. */
  readonly id: string;
  digest: string;
}

const writeTails = new WeakMap<EntriesTarget, Promise<unknown>>();

/**
 * Run a write to the section's file after every write before it, the heading's
 * and the panel's alike: each names the digest the one before left.
 */
export const serialWrite = <T>(target: EntriesTarget, op: () => Promise<T>): Promise<T> => {
  const run = (writeTails.get(target) ?? Promise.resolve()).then(op);
  writeTails.set(target, run.then(() => {}, () => {}));
  return run;
};

export interface EntriesPanel {
  readonly el: HTMLElement;
  /** Whether `node` is part of the panel. */
  readonly contains: (node: Node | null) => boolean;
  /** Writing or redrawing: focus leaving a row then is the panel's own doing, not the person leaving. */
  readonly busy: () => boolean;
  readonly close: () => void;
}

addStyles(`
.dev-frontmatter {
  display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content; align-items: center; gap: 2px 8px;
  margin-block: 6px 10px; padding: 6px 8px; max-inline-size: 40rem;
  font: 0.8125rem/1.4 system-ui, sans-serif; color: var(--text-color, #1b1b21);
  background: color-mix(in srgb, var(--link-color, #174d8b) 4%, transparent); border-radius: 6px;
}
.dev-frontmatter-label { font-size: 0.75rem; color: var(--muted-color, #6b6b76); white-space: nowrap; }
.dev-frontmatter-value { display: flex; gap: 6px; min-inline-size: 0; }
.dev-frontmatter input {
  flex: 1 1 auto; min-inline-size: 0; min-block-size: 26px; padding-inline: 6px; font: inherit; color: inherit;
  background: color-mix(in srgb, var(--link-color, #174d8b) 6%, transparent); border: 0; border-radius: 4px; outline: none;
}
.dev-frontmatter input.dev-frontmatter-key { flex: 0 1 9rem; font-family: var(--font-mono, ui-monospace, monospace); }
.dev-frontmatter input:focus { background: color-mix(in srgb, var(--link-color, #174d8b) 16%, transparent); }
.dev-frontmatter input[readonly] { opacity: 0.6; }
.dev-frontmatter button {
  display: inline-grid; place-items: center; inline-size: 26px; block-size: 26px; padding: 0; color: var(--muted-color, #6b6b76);
  background: transparent; border: 0; border-radius: 4px; cursor: pointer;
}
.dev-frontmatter button svg { flex: none; }
.dev-frontmatter button:hover, .dev-frontmatter button:focus-visible { color: var(--text-color, #1b1b21); background: color-mix(in srgb, currentColor 10%, transparent); }
/* A ghost row: an entry row's extent and height (an input's 26px plus its 1px padding, twice), in a dashed outline, the whole of it the button. */
.dev-frontmatter button.dev-frontmatter-add {
  grid-column: 1 / -1; display: flex; justify-content: center; align-items: center; gap: 6px;
  inline-size: auto; block-size: auto; min-block-size: 28px; padding-inline: 6px;
  font: inherit; color: var(--muted-color, #6b6b76); border: 1px dashed currentcolor; border-radius: 4px;
}
.dev-frontmatter-add > span { display: block; }
@supports (text-box: trim-both cap alphabetic) {
  .dev-frontmatter-add > span { text-box: trim-both cap alphabetic; }
}
@media (pointer: coarse) { .dev-frontmatter button, .dev-frontmatter input { min-block-size: 40px; } .dev-frontmatter button { inline-size: 40px; block-size: 40px; } .dev-frontmatter button.dev-frontmatter-add { inline-size: auto; block-size: auto; min-block-size: 42px; } }
`);

/** The forest's trees as `<option>`s for the address fields; with no completion, the fields still take any address. */
const treeOptions = async (file: string): Promise<HTMLDataListElement> => datalistOf(await treeEntries(file));

/** A row of the panel: an entry as written (null for a new one not yet written), its field, and its elements. */
interface Row {
  entry: Entry | null;
  readonly command: EntryCommand;
  readonly field: HTMLInputElement;
  readonly key: HTMLInputElement | null;
  readonly els: readonly HTMLElement[];
  /** Taken off the panel at the click, its removal still being written: drawn nowhere, put back if the write is refused. */
  removing: boolean;
  /** A new row whose addition is being written: the command and value it adds, so the entry takes its place when it lands. */
  adding: { readonly command: EntryCommand; readonly key: string | null; readonly value: string } | null;
}

/** Each entry's identity across a re-read: command, key, value and which of its equals it is, so a row outlives the writes of others. */
const identities = (entries: readonly (Entry | null)[]): string[] => {
  const seen = new Map<string, number>();
  return entries.map((e) => {
    if (e === null) return "";
    const base = `${e.command}\u0000${e.key ?? ""}\u0000${e.value}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}\u0000${n}`;
  });
};

/** Open the entries panel for `target` after `anchor` (the heading's header). */
export const openEntries = async (anchor: HTMLElement, target: EntriesTarget, entries: readonly Entry[]): Promise<EntriesPanel> => {
  const panel = document.createElement("div");
  panel.className = "dev-frontmatter";
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "Frontmatter");
  anchor.after(panel);
  const trees = await treeOptions(target.file);
  panel.append(trees);
  let menu: PrefixMenu | null = null;
  /** Writes queued or running: they go one at a time, each naming its entry as it is when its turn comes. */
  let pending = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let redrawing = false;
  let rows: Row[] = [];

  /** Take away the panel's error box, if it shows one. */
  const clearError = (): void => {
    const next = panel.nextElementSibling;
    if (next?.classList.contains("dev-source-error") === true) next.remove();
  };

  const fail = (message: string): void => {
    clearError();
    const box = errorBox(message);
    box.addEventListener("click", () => box.remove());
    panel.after(box);
  };

  /** Run `op` after every write before it. */
  const enqueue = (op: () => Promise<void>): void => {
    pending += 1;
    queue = queue.then(op).catch((error: unknown) => { fail(`Not saved: ${error instanceof Error ? error.message : String(error)}.`); }).finally(() => { pending -= 1; });
  };

  /** Send one write; on success read the entries again and match the rows to them. */
  const send = (body: Readonly<Record<string, string>>, then: Focus): Promise<boolean> => serialWrite(target, async () => {
    const answer = await postDev("frontmatter-entry", { file: target.file }, { digest: target.digest, id: target.id, ...body });
    if (!answer.ok) { fail(`Not saved: ${answer.reason}.`); return false; }
    clearError();
    // The bytes the write replaced: the page shifts its spans past them and stays editable. An answer without them waits for the rebuild.
    const view = answer.body["view"] as ViewFile | undefined;
    const edit = answer.body["edit"] as SpanEdit | undefined;
    if (view === undefined || edit === undefined) markStale();
    else { shiftPageSpans(edit); setView(target.file, view); }
    const read = await postDev("frontmatter", { file: target.file }, { id: target.id });
    if (!read.ok) { fail(`Saved, but the frontmatter could not be read again: ${read.reason}.`); return true; }
    target.digest = read.body["digest"] as string;
    reconcile(read.body["entries"] as readonly Entry[], then);
    return true;
  });

  const input = (value: string, label: string, command: EntryCommand | null): HTMLInputElement => {
    const field = document.createElement("input");
    field.type = "text";
    field.value = value;
    field.autocomplete = "off";
    field.spellcheck = false;
    field.setAttribute("aria-label", label);
    if (command === "date") field.placeholder = "2026-11-28";
    if (command !== null && COMMANDS[command].address) field.setAttribute("list", trees.id);
    return field;
  };

  const removeButton = (onRemove: () => void): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.innerHTML = glyph("trash-2", 14);
    button.setAttribute("aria-label", "Remove");
    button.title = "Remove";
    button.addEventListener("click", onRemove);
    return button;
  };

  const dropRow = (row: Row): void => {
    rows = rows.filter((r) => r !== row);
    for (const el of row.els) el.remove();
  };

  /** A row for an entry as written: Enter or leaving it writes a change, queued behind other writes. */
  const entryRow = (entry: Entry): Row => {
    const label = document.createElement("span");
    label.className = "dev-frontmatter-label";
    label.textContent = entry.key === null ? COMMANDS[entry.command].label : `${COMMANDS[entry.command].label} ${entry.key}`;
    const field = input(entry.value, label.textContent, entry.command);
    const value = document.createElement("span");
    value.className = "dev-frontmatter-value";
    value.append(field);
    const row: Row = { entry, command: entry.command, field, key: null, els: [], removing: false, adding: null };
    const save = (): void => {
      enqueue(async () => {
        const now = row.entry;
        // Gone (removed meanwhile), or already as typed (Enter, then leaving the field).
        if (now === null || !rows.includes(row) || normalise(field.value) === now.value) return;
        field.readOnly = true;
        const next = normalise(field.value);
        // Written as typed, the row is the entry it becomes: it keeps its place, its focus and its field.
        const ok = await (async () => {
          const was = row.entry;
          row.entry = next === "" ? was : { ...now, value: next };
          const sent = await send({ entry: now.id, value: field.value }, { row: rows.indexOf(row) });
          if (!sent) row.entry = was;
          return sent;
        })();
        field.readOnly = false;
        if (!ok) field.focus();
      });
    };
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); save(); }
    });
    field.addEventListener("change", save);
    const remove = removeButton(() => {
      if (row.removing) return;
      // Gone at the click, not when the write lands: a row vanishing later would move what is under the pointer.
      const index = rows.indexOf(row);
      row.removing = true;
      // Taking away the focused button blurs it (at once, in Chromium): the panel's own doing, not the person leaving.
      redrawing = true;
      try {
        place();
        (rows.filter((r) => !r.removing)[index]?.field ?? addButton).focus();
      } finally {
        redrawing = false;
      }
      enqueue(async () => {
        const now = row.entry;
        if (now === null || !rows.includes(row)) return;
        const sent = await send({ entry: now.id, value: "" }, { row: index });
        if (!sent) { row.removing = false; redrawing = true; try { place(); } finally { redrawing = false; } }
        else if (rows.includes(row)) dropRow(row);
      });
    });
    return Object.assign(row, { els: [label, value, remove] });
  };

  /** A row for a new entry of `command`: written on Enter or leaving it, dropped on Escape while empty. */
  const newRow = (command: EntryCommand): Row => {
    const label = document.createElement("span");
    label.className = "dev-frontmatter-label";
    label.textContent = COMMANDS[command].label;
    const value = document.createElement("span");
    value.className = "dev-frontmatter-value";
    const key = command === "meta" ? input("", "Meta key", null) : null;
    if (key !== null) { key.classList.add("dev-frontmatter-key"); key.placeholder = "key"; value.append(key); }
    const field = input("", label.textContent, command);
    field.dataset["new"] = command;
    value.append(field);
    const row: Row = { entry: null, command, field, key, els: [], removing: false, adding: null };
    let written = false;
    const save = (): void => {
      if (written || field.value.trim() === "") return;
      written = true;
      enqueue(async () => {
        if (!rows.includes(row)) return;
        field.readOnly = true;
        row.adding = { command, key: key === null ? null : key.value.trim(), value: normalise(field.value) };
        const ok = await send({ command, value: field.value, ...(key === null ? {} : { key: key.value.trim() }) }, { last: command });
        // Landed: the entry's own row took this one's place (reconcile). Refused: it stays, to correct.
        if (ok) {
          if (rows.includes(row)) dropRow(row);
          return;
        }
        row.adding = null;
        written = false;
        field.readOnly = false;
        field.focus();
      });
    };
    for (const f of key === null ? [field] : [key, field]) {
      f.addEventListener("keydown", (event) => {
        if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); if (f === key) field.focus(); else save(); }
        if (event.key === "Escape" && field.value === "" && (key === null || key.value === "")) { event.preventDefault(); event.stopPropagation(); dropRow(row); }
      });
    }
    field.addEventListener("change", save);
    return Object.assign(row, { els: [label, value, removeButton(() => { if (!written) dropRow(row); })] });
  };

  const addButton = document.createElement("button");
  addButton.type = "button";
  addButton.className = "dev-frontmatter-add";
  addButton.innerHTML = `${glyph("plus", 14)}<span>Add to the frontmatter</span>`;

  /** The commands that may be added: every one that takes several, and the single ones the section lacks. */
  const addable = (): EntryCommand[] => ENTRY_COMMANDS.filter((c) => COMMANDS[c].many || !rows.some((r) => r.entry?.command === c));

  /**
   * Draw the rows: those being removed taken out, those not on the panel yet (put
   * back after a refused removal) inserted before the next row that is. Nothing
   * already on the panel moves: a person may be pointing at it.
   */
  const place = (): void => {
    if (!addButton.isConnected) panel.append(addButton);
    for (const r of rows) if (r.removing) for (const el of r.els) el.remove();
    const shown = rows.filter((r) => !r.removing);
    for (const [i, r] of shown.entries()) {
      if (r.els[0]!.isConnected) continue;
      const next = shown.slice(i + 1).find((n) => n.els[0]!.isConnected)?.els[0] ?? addButton;
      for (const el of r.els) next.before(el);
    }
  };

  /**
   * Match the rows to the entries as now written: a row whose entry is still there
   * (same command, key and value) stays, with what is typed in it and its focus;
   * others go, new entries get rows; rows of entries not yet written stay last.
   * Elements already in place are not moved, since moving a focused one blurs it.
   */
  const reconcile = (now: readonly Entry[], then: Focus | null): void => {
    redrawing = true;
    try {
      const written = rows.filter((r) => r.entry !== null);
      const ids = identities(written.map((r) => r.entry));
      const byIdentity = new Map(written.map((r, i) => [ids[i]!, r]));
      const drafts = rows.filter((r) => r.entry === null);
      const matched = identities(now).map((id, i) => {
        const entry = now[i]!;
        const row = byIdentity.get(id);
        byIdentity.delete(id);
        if (row !== undefined) { row.entry = entry; return row; }
        const fresh = entryRow(entry);
        // An entry a new row just added: drawn where that row is, so nothing on the panel moves when the write lands.
        const draft = drafts.find((d) => d.adding !== null && d.adding.command === entry.command && d.adding.value === entry.value && d.adding.key === entry.key);
        if (draft !== undefined) {
          const focused = draft.els.some((el) => el.contains(document.activeElement));
          draft.els[0]!.before(...fresh.els);
          for (const el of draft.els) el.remove();
          drafts.splice(drafts.indexOf(draft), 1);
          if (focused) fresh.field.focus();
        }
        return fresh;
      });
      for (const stale of byIdentity.values()) for (const el of stale.els) el.remove();
      rows = [...matched, ...drafts];
      place();
      if (then === null || panel.contains(document.activeElement)) return;
      // Focus was in a row that went: the same place (or the one after a removed row), the new entry, else the add button.
      const shown = matched.filter((r) => !r.removing);
      const index = "row" in then ? Math.min(then.row, shown.length - 1) : lastIndexOf(shown.map((r) => r.entry!), then.last);
      (shown[index]?.field ?? addButton).focus();
    } finally {
      redrawing = false;
    }
  };

  menu = createPrefixMenu((command) => {
    menu?.hide();
    const row = newRow(command as EntryCommand);
    rows.push(row);
    for (const el of row.els) addButton.before(el);
    (row.key ?? row.field).focus();
  });
  addButton.addEventListener("click", () => {
    if (menu?.isOpen() === true) { menu.hide(); return; }
    menu?.show(addable().map((c) => ({ key: c, label: COMMANDS[c].label, code: `\\${c}`, where: "" })), addButton.getBoundingClientRect());
  });
  addButton.addEventListener("keydown", (event) => {
    if (menu?.key(event) === true) { event.preventDefault(); event.stopPropagation(); }
  });

  reconcile(entries, null);
  return {
    el: panel,
    contains: (node) => node !== null && panel.contains(node),
    busy: () => pending > 0 || redrawing,
    close: () => {
      menu?.destroy();
      clearError();
      panel.remove();
    },
  };
};
