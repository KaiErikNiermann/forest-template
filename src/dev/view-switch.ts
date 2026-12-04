/**
 * Switching between the four views of the same place (TASK-1.31.3): a tree's
 * document page, its AST view, the flow board and the graph. One key per view
 * (src/dev/hotkeys.ts) opens it on the current place, and the place travels
 * in the address, so a reload or the browser's back keeps it:
 *
 *   document  /<site>/<tree>/#at=<start>-<end>   scrolls to and focuses the block
 *   ast       /__dev/ast/?tree=<tree>&at=<start>-<end>   selects its node
 *   board     /<site>/flow/?tree=<tree>          adds the tree's card, centred
 *   graph     /<site>/graph/?focus=<tree>        highlights and centres its node
 *
 * `at` is a byte range of the tree's own file, as a page's data-src spans and
 * the AST view's nodes carry it. The board and the graph hold whole trees, so
 * they take only the tree. Pure: the pages that act on a place read it here.
 *
 * The split view (TASK-1.31.4) holds the document beside one of the other
 * three: `/__dev/split/?tree=<tree>&view=board|graph&at=<start>-<end>`; its
 * AST form is the AST view itself, which is that split already.
 */
import { bindings, pressed, type HotkeyAction } from "./hotkeys";

export type ViewKind = "document" | "ast" | "board" | "graph";

export interface ByteRange { readonly start: number; readonly end: number }

/** Where the user is: a tree, and the bytes of its file the place covers (null for the tree as a whole). */
export interface Place { readonly tree: string; readonly at: ByteRange | null }

const KEYS: readonly (readonly [HotkeyAction, ViewKind])[] = [
  ["view-document", "document"],
  ["view-ast", "ast"],
  ["view-board", "board"],
  ["view-graph", "graph"],
];

/** The view whose key `event` is, if any. */
export const viewKeyOf = (event: KeyboardEvent): ViewKind | null => {
  const current = bindings();
  return KEYS.find(([action]) => pressed(event, action, current))?.[1] ?? null;
};

/** The address of a tree file (`trees/0008.tree`, `trees/references/x.tree`), or null for any other path. */
export const treeOfFile = (file: string): string | null => /^trees\/(?:references\/)?([\w-]+)\.tree$/.exec(file)?.[1] ?? null;

/** `12-34` as a range; null for anything else. */
export const parseRange = (text: string | null): ByteRange | null => {
  const match = /^(\d+)-(\d+)$/.exec(text ?? "");
  if (match === null) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end ? { start, end } : null;
};

export const formatRange = (range: ByteRange): string => `${range.start}-${range.end}`;

/** The range a document address's hash names (`#at=12-34`). */
export const rangeOfHash = (hash: string): ByteRange | null => parseRange(new URLSearchParams(hash.replace(/^#/, "")).get("at"));

/** The address of `kind`'s view of `place`, on the site served under `/<site>/`. */
export const viewUrl = (kind: ViewKind, place: Place, site: string): string => {
  const tree = encodeURIComponent(place.tree);
  const at = place.at === null ? "" : formatRange(place.at);
  switch (kind) {
    case "document": { return `/${site}/${tree}/${at === "" ? "" : `#at=${at}`}`;
    }
    case "ast": { return `/__dev/ast/?tree=${tree}${at === "" ? "" : `&at=${at}`}`;
    }
    case "board": { return `/${site}/flow/?tree=${tree}`;
    }
    case "graph": { return `/${site}/graph/?focus=${tree}`;
    }
  }
};

/** Which view a page is, from its path; null for a page that is none of them (the forest's index, say). */
export const viewOfPath = (pathname: string, site: string): ViewKind | null => {
  if (pathname === "/__dev/ast/" || pathname === "/__dev/ast") return "ast";
  const rest = pathname.startsWith(`/${site}/`) ? pathname.slice(site.length + 2).replace(/\/$/, "") : null;
  if (rest === null || rest === "" || rest.includes("/")) return null;
  if (rest === "flow") return "board";
  if (rest === "graph") return "graph";
  return "document";
};

/** What the second pane of a split shows: the document is always the first. */
export type SecondView = Exclude<ViewKind, "document">;

export const SECOND_VIEWS: readonly SecondView[] = ["ast", "board", "graph"];

export const isSecondView = (value: unknown): value is SecondView => (SECOND_VIEWS as readonly unknown[]).includes(value);

/** The view after `kind`, wrapping: what the split key steps through. */
export const nextSecondView = (kind: SecondView): SecondView => SECOND_VIEWS[(SECOND_VIEWS.indexOf(kind) + 1) % SECOND_VIEWS.length]!;

const SECOND_VIEW_KEY = "forester-dev-split-view";

/** The view the split showed last (the AST view the first time), so opening one repeats it. */
export const lastSecondView = (): SecondView => {
  try {
    const saved = localStorage.getItem(SECOND_VIEW_KEY);
    if (isSecondView(saved)) return saved;
  } catch { /* storage unavailable: the default */ }
  return "ast";
};

export const rememberSecondView = (kind: SecondView): void => {
  try { localStorage.setItem(SECOND_VIEW_KEY, kind); } catch { /* storage unavailable: nothing kept */ }
};

/** The address of the split of `place`'s document and `kind`'s view, on the site served under `/<site>/`. */
export const splitUrl = (kind: SecondView, place: Place, site: string): string => {
  if (kind === "ast") return viewUrl("ast", place, site);
  const at = place.at === null ? "" : `&at=${formatRange(place.at)}`;
  return `/__dev/split/?tree=${encodeURIComponent(place.tree)}&view=${kind}${at}`;
};
