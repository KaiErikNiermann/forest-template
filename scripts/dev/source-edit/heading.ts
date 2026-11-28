/*
 * A section's title and taxon, edited in its heading (TASK-1.16.2).
 *
 * Double-click (or double-tap) a heading's title or taxon: both turn into
 * fields in place, holding their source (`\title{…}` and `\taxon{…}` as
 * written, not the numbered "Definition 1.1."). The taxon field completes
 * from the forest's taxa (/__dev/taxa), most used first. Tab and Shift+Tab
 * go between the two fields; Enter saves, and so does leaving them; Escape
 * cancels (closing the completion list first). An empty taxon removes it; a
 * section without one gets one. Alt+R (../hotkeys.ts) opens the heading of the
 * section holding the hovered block, or the block in view.
 *
 * Which section: an inline `\subtree` by its own span; the page's tree, or a
 * transcluded one, by the address its heading links to (the title belongs to
 * that tree's file, not to the `\transclude` the section was drawn from).
 * Writes go through /__dev/frontmatter-set, which parses the result with
 * forester before it writes.
 */

import type { ViewFile } from "../../build/prose/view";
import { bindings, pressed } from "../hotkeys";
import { blockInView, markStale } from "./blocks";
import { addStyles, errorBox, onContentSwapped, registerBusy, registerOpener, spanOf, whileOpening } from "./core";
import { settled } from "./pending";
import { lastPointerWasTouch, onDoubleTap } from "./taps";
import { headers, nodeAt, postDev, setView, viewOf } from "./views";

type Field = "title" | "taxon";

interface Section {
  readonly where: { readonly file: string } | { readonly tree: string };
  /** "r" for a tree's own frontmatter, else an inline subtree's node id. */
  readonly id: string;
  /** For a subtree: the digest of the file its id was read from, which the server checks the file against. */
  readonly digest?: string;
}

interface Session {
  readonly h1: HTMLElement;
  readonly file: string;
  readonly id: string;
  digest: string;
  readonly was: Readonly<Record<Field, string>>;
  readonly inputs: Readonly<Record<Field, HTMLInputElement>>;
  /** The heading's own taxon and title, put aside (hidden, in place) while the fields show. */
  readonly aside: HTMLElement;
  readonly list: HTMLElement;
  saving: boolean;
}

let session: Session | null = null;

// ---- which section a heading belongs to

const addressOf = (h1: HTMLElement): string | null => {
  const href = h1.querySelector<HTMLAnchorElement>(":scope > a.slug")?.getAttribute("href") ?? "";
  return /\/([^/]+)\/$/.exec(href)?.[1] ?? null;
};

const sectionOf = async (h1: HTMLElement): Promise<Section | null> => {
  const block = h1.closest<HTMLElement>("section.block");
  if (block === null) return null;
  const span = spanOf(block);
  if (span !== null) {
    const view = await viewOf(span.file);
    const node = view === null ? undefined : nodeAt(view, span.start, span.end);
    if (node?.kind === "subtree" && view !== null) return { where: { file: span.file }, id: node.id, digest: view.digest };
  }
  // The page's own tree, or one transcluded here: its heading links to its address.
  const address = addressOf(h1);
  return address === null ? null : { where: { tree: address }, id: "r" };
};

// ---- taxa, for completion

interface Taxon { readonly taxon: string; readonly uses: number }
let taxa: Promise<readonly Taxon[]> | null = null;

const loadTaxa = (): Promise<readonly Taxon[]> => {
  taxa ??= fetch("/__dev/taxa", { headers: headers(), signal: AbortSignal.timeout(15_000) })
    .then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return ((await r.json()) as { taxa: readonly Taxon[] }).taxa;
    })
    .catch((error: unknown) => {
      // Not kept: the next field that opens asks again.
      taxa = null;
      console.warn("the forest's taxa could not be loaded", error);
      return [];
    });
  return taxa;
};

/** Taxa matching `typed`: those starting so first, then those holding it; at most 8. */
const matchingTaxa = (all: readonly Taxon[], typed: string): readonly Taxon[] => {
  const q = typed.trim().toLowerCase();
  const starts = all.filter((t) => t.taxon.toLowerCase().startsWith(q));
  const holds = q === "" ? [] : all.filter((t) => !t.taxon.toLowerCase().startsWith(q) && t.taxon.toLowerCase().includes(q));
  return [...starts, ...holds].filter((t) => t.taxon !== typed.trim()).slice(0, 8);
};

let selected = -1;

const showTaxa = async (s: Session): Promise<void> => {
  const shown = matchingTaxa(await loadTaxa(), s.inputs.taxon.value);
  if (session !== s || document.activeElement !== s.inputs.taxon) return;
  if (shown.length === 0) { s.list.hidden = true; return; }
  selected = Math.min(selected, shown.length - 1);
  s.list.replaceChildren(...shown.map((t, i) => {
    const item = document.createElement("div");
    item.className = "dev-palette-item";
    item.setAttribute("role", "option");
    item.id = `dev-taxon-${i}`;
    item.dataset["taxon"] = t.taxon;
    item.setAttribute("aria-selected", String(i === selected));
    const label = document.createElement("span");
    label.textContent = t.taxon;
    item.append(label);
    // How many sections use it; a default nobody uses yet shows no count.
    if (t.uses > 0) {
      const uses = document.createElement("code");
      uses.textContent = String(t.uses);
      item.append(uses);
    }
    item.addEventListener("mousedown", (event) => { event.preventDefault(); });
    item.addEventListener("click", () => { pickTaxon(s, t.taxon); });
    return item;
  }));
  s.list.hidden = false;
  const rect = s.inputs.taxon.getBoundingClientRect();
  s.list.style.insetBlockStart = `${rect.bottom + 4 + window.scrollY}px`;
  s.list.style.insetInlineStart = `${Math.max(4, Math.min(rect.left, document.documentElement.clientWidth - s.list.offsetWidth - 4)) + window.scrollX}px`;
};

const pickTaxon = (s: Session, taxon: string): void => {
  s.inputs.taxon.value = taxon;
  fit(s.inputs.taxon);
  s.list.hidden = true;
  selected = -1;
};

// ---- the fields

/** An input as wide as its text (`field-sizing` is not in every engine). */
const fit = (input: HTMLInputElement): void => {
  input.size = Math.max(input.value.length, input.placeholder.length, 4) + 1;
};

const field = (name: Field, value: string): HTMLInputElement => {
  const input = document.createElement("input");
  input.type = "text";
  input.className = `dev-heading-input dev-heading-${name}`;
  input.value = value;
  input.placeholder = name === "taxon" ? "Taxon" : "Title";
  input.setAttribute("aria-label", name === "taxon" ? "Taxon" : "Title");
  input.spellcheck = name === "title";
  input.autocomplete = "off";
  fit(input);
  return input;
};

/** The heading's title nodes: everything but the taxon, the address link and the actions. */
const titleNodes = (h1: HTMLElement): Node[] =>
  [...h1.childNodes].filter((n) => !(n instanceof HTMLElement && (n.matches(".taxon, a.slug, .header-actions"))));

const fail = (h1: HTMLElement, message: string): void => {
  const header = h1.parentElement ?? h1;
  header.querySelector(":scope > .dev-source-error")?.remove();
  const box = errorBox(message);
  box.addEventListener("click", () => box.remove());
  header.append(box);
};

const open = (h1: HTMLElement, focus: Field): Promise<void> => whileOpening(async () => {
  if (session !== null) return;
  const section = await sectionOf(h1);
  if (section === null) { fail(h1, "This heading's frontmatter cannot be found."); return; }
  if ("file" in section.where) await settled(section.where.file);
  const answer = await postDev("frontmatter", section.where, { id: section.id, ...(section.digest === undefined ? {} : { digest: section.digest }) });
  if (!h1.isConnected || session !== null) return;
  if (!answer.ok) { fail(h1, `Cannot edit this heading: ${answer.reason}.`); return; }
  const { digest, fields, file } = answer.body as { digest: string; fields: Record<Field, string | null>; file: string };
  const was = { title: fields.title ?? "", taxon: fields.taxon ?? "" };
  const inputs = { taxon: field("taxon", was.taxon), title: field("title", was.title) };
  const taxonSpan = h1.querySelector<HTMLElement>(":scope > .taxon");
  const hide = [...(taxonSpan === null ? [] : [taxonSpan]), ...titleNodes(h1)];
  const aside = document.createElement("span");
  aside.hidden = true;
  h1.insertBefore(aside, hide[0] ?? h1.firstChild);
  aside.append(...hide);
  aside.after(inputs.taxon, inputs.title);
  const list = document.createElement("div");
  list.className = "dev-palette dev-heading-taxa";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  document.body.append(list);
  h1.classList.add("dev-heading-editing");
  const s: Session = { h1, file, id: section.id, digest, was, inputs, aside, list, saving: false };
  session = s;
  selected = -1;
  for (const input of [inputs.taxon, inputs.title]) {
    input.addEventListener("input", () => { fit(input); if (input === inputs.taxon) { selected = -1; void showTaxa(s); } });
    input.addEventListener("keydown", (event) => { onKey(s, input, event); });
  }
  inputs.taxon.addEventListener("focus", () => { void showTaxa(s); });
  inputs[focus].focus();
  inputs[focus].select();
});

/** Put the heading back as it was drawn. */
const close = (s: Session): void => {
  if (session === s) session = null;
  s.list.remove();
  s.inputs.taxon.remove();
  s.inputs.title.remove();
  s.aside.replaceWith(...s.aside.childNodes);
  s.h1.classList.remove("dev-heading-editing");
};

const save = async (s: Session): Promise<void> => {
  if (s.saving || session !== s) return;
  const changed = (["taxon", "title"] as const).filter((f) => s.inputs[f].value.trim() !== s.was[f].trim());
  if (changed.length === 0) { close(s); return; }
  s.saving = true;
  s.h1.classList.add("dev-heading-saving");
  s.list.hidden = true;
  for (const input of Object.values(s.inputs)) input.readOnly = true;
  for (const name of changed) {
    const answer = await postDev("frontmatter-set", { file: s.file }, { digest: s.digest, id: s.id, field: name, value: s.inputs[name].value });
    if (!answer.ok) {
      // What was written stays written; the rest can be corrected and saved again.
      s.saving = false;
      s.h1.classList.remove("dev-heading-saving");
      for (const input of Object.values(s.inputs)) input.readOnly = false;
      fail(s.h1, `Not saved: ${answer.reason}.`);
      s.inputs[name].focus();
      return;
    }
    const view = answer.body["view"] as ViewFile | undefined;
    if (view !== undefined) { s.digest = view.digest; setView(s.file, view); }
    markStale();
  }
  // The rebuild brings the heading as written; until then the fields show it.
};

/** The taxon selected in the open completion list, if any. */
const chosenTaxon = (s: Session, input: HTMLInputElement): string | undefined =>
  input === s.inputs.taxon && !s.list.hidden ? s.list.querySelectorAll<HTMLElement>(".dev-palette-item")[selected]?.dataset["taxon"] : undefined;

/** Move the completion list's selection one step; false when there is no list to step through. */
const stepTaxa = (s: Session, input: HTMLInputElement, down: boolean): boolean => {
  const items = [...s.list.querySelectorAll<HTMLElement>(".dev-palette-item")];
  const n = items.length;
  if (input !== s.inputs.taxon || s.list.hidden || n === 0) return false;
  selected = down ? (selected + 1) % n : (selected <= 0 ? n - 1 : selected - 1);
  for (const [i, item] of items.entries()) item.setAttribute("aria-selected", String(i === selected));
  input.setAttribute("aria-activedescendant", `dev-taxon-${selected}`);
  return true;
};

const onKey = (s: Session, input: HTMLInputElement, event: KeyboardEvent): void => {
  const key = event.key;
  if (key === "ArrowDown" || key === "ArrowUp") {
    if (stepTaxa(s, input, key === "ArrowDown")) event.preventDefault();
    return;
  }
  if (key !== "Enter" && key !== "Tab" && key !== "Escape") return;
  event.preventDefault();
  const chosen = chosenTaxon(s, input);
  if (key === "Escape") {
    event.stopPropagation();
    if (!s.list.hidden) s.list.hidden = true;
    else if (!s.saving) close(s);
    return;
  }
  if (chosen !== undefined) pickTaxon(s, chosen);
  // The two fields take turns; Tab never leaves the heading while it is being edited.
  if (key === "Tab") (input === s.inputs.taxon ? s.inputs.title : s.inputs.taxon).focus();
  else if (chosen === undefined) void save(s);
};

/** The heading a double-click or double-tap at `target` edits, and which field; null when it is not a heading's title or taxon. */
const headingAt = (target: EventTarget | null): { readonly h1: HTMLElement; readonly field: Field } | null => {
  const el = target instanceof Element ? target : null;
  const h1 = el?.closest<HTMLElement>("section.block header h1") ?? null;
  if (h1 === null || el?.closest("a.slug, .header-actions, .dev-heading-input") != null) return null;
  return { h1, field: el?.closest(".taxon") == null ? "title" : "taxon" };
};

export const initHeadingEditor = (): void => {
  addStyles(`
.dev-heading-input {
  font: inherit; color: inherit; letter-spacing: inherit; padding: 0 2px; margin: 0;
  background: color-mix(in srgb, var(--link-color, #174d8b) 6%, transparent);
  border: 0; border-block-end: 1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius: 2px; outline: none;
}
.dev-heading-input:focus { border-block-end-color: var(--link-color, #174d8b); }
.dev-heading-taxon { margin-inline-end: 0.4em; color: var(--muted-color, #6b6b76); }
.dev-heading-saving .dev-heading-input { opacity: 0.6; }
.dev-heading-taxa { inline-size: auto; min-inline-size: 12rem; }
.dev-heading-taxa[hidden] { display: none; }
`);
  document.addEventListener("dblclick", (event) => {
    if (session !== null || lastPointerWasTouch()) return;
    const at = headingAt(event.target);
    if (at === null) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    void open(at.h1, at.field);
  });
  onDoubleTap((target) => {
    const at = session === null ? headingAt(target) : null;
    if (at === null) return false;
    void open(at.h1, at.field);
    return true;
  });
  // In a heading being edited, a click places the caret; it must not fold the section (the heading is in its summary).
  document.addEventListener("click", (event) => {
    if (session?.h1.contains(event.target as Node) === true) event.preventDefault();
  }, true);
  // Leaving both fields saves, as leaving a paragraph being edited does.
  document.addEventListener("focusout", (event) => {
    const s = session;
    if (s === null || s.saving) return;
    const next = event.relatedTarget as Node | null;
    if (next !== null && (s.h1.contains(next) || s.list.contains(next))) return;
    if (event.target === s.inputs.taxon || event.target === s.inputs.title) void save(s);
  });
  // Open, the fields hold the page's reload; once saving, the reload is what they wait for.
  registerBusy(() => session !== null && !session.saving);
  document.addEventListener("keydown", (event) => {
    if (session !== null || !pressed(event, "edit-heading", bindings())) return;
    const at = event.target instanceof HTMLElement ? event.target : null;
    if (at !== null && (at.isContentEditable || at.closest("input, textarea, select, math-field") !== null)) return;
    event.preventDefault();
    void blockInView().then((block) => {
      const section = block?.el.closest<HTMLElement>("section.block") ?? document.querySelector<HTMLElement>("article section.block");
      const h1 = section?.querySelector<HTMLElement>("header h1") ?? null;
      if (h1 !== null) void open(h1, "title");
    });
  });
  // A section opens at its title.
  registerOpener((el) => {
    const h1 = el.matches("section.block") ? el.querySelector<HTMLElement>("header h1") : null;
    if (h1 === null || session !== null) return false;
    void open(h1, "title");
    return true;
  });
  // The rebuilt page draws the heading afresh.
  onContentSwapped(() => { if (session !== null) close(session); });
};
