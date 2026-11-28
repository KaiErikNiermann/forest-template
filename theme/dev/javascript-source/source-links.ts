/**
 * source-links.ts — resolve each header's "open this tree's source" button.
 *
 * The renderer emits every addressed header's button with no href
 * (render/shell.ts `sourceButton`), because where a tree's source lives depends
 * on who is looking:
 *
 *   - on the published site, the file on the code host, at the right line;
 *   - on localhost, the author's editor, with the cursor on that line.
 *
 * Both are composed here from `source-map.json`, whose `host` and `editor`
 * fields are `{path}`/`{line}`(/`{root}`) templates resolved at build time
 * (build/source-links/config.ts). The absolute checkout path an editor URI needs
 * is never published — the dev server hands it over at serve time as
 * `window.__devRoot`, and its absence is what marks a page as "not dev".
 */

declare global {
  interface Window {
    /** Absolute path of the checkout, injected by server.ts on loopback only. */
    __devRoot?: string;
  }
}

/** `[repo-relative path, 1-based line]`. */
type SourceEntry = readonly [file: string, line: number];

interface SourceMap {
  readonly version: number;
  readonly host: string | null;
  readonly editor: string;
  readonly entries: Readonly<Record<string, SourceEntry>>;
}

const SELECTOR = "a.source-button[data-source-uri]";

const isLoopback = (): boolean =>
  globalThis.location.hostname === "localhost" || globalThis.location.hostname === "127.0.0.1";

// `replace` with a /g regex rather than replaceAll: the browser bundle targets an
// older lib (see theme/dev/tsconfig.json) than the build scripts do.
const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(/\{(\w+)\}/g, (whole: string, key: string) => values[key] ?? whole);

/**
 * Which template applies. A dev server that told us the checkout root wins, so
 * `just serve` opens the editor; everything else gets the code host, or nothing
 * when the forest has no host configured.
 */
const templateFor = (map: SourceMap): { readonly template: string; readonly root: string } | null => {
  const root = window.__devRoot;
  if (root !== undefined && root !== "" && isLoopback()) return { template: map.editor, root };
  return map.host === null ? null : { template: map.host, root: "" };
};

/**
 * Addresses are case-folded on disk (the compiler treats `008j` and `008J` as
 * one tree), and the source map is keyed that way, so look up folded.
 */
const entryFor = (map: SourceMap, address: string): SourceEntry | undefined =>
  map.entries[address.toLowerCase()];

/** Ask the dev server to launch the editor itself. Resolves false if it cannot. */
const openViaDevServer = async (address: string): Promise<boolean> => {
  try {
    const response = await fetch(`/__dev/open?tree=${encodeURIComponent(address)}`, {
      headers: { "X-Forester-Dev-Token": (window as Window & { __devToken?: string }).__devToken ?? "" },
    });
    return response.ok;
  } catch {
    return false;
  }
};

/**
 * Two things have to happen on click.
 *
 * The disclosure must not toggle: the button sits inside the `<summary>` of its
 * `<details>`, whose activation behaviour fires as the click bubbles up to it. The
 * graph button beside it gets away with this only because following it unloads the
 * page — an editor URI does not, so without stopPropagation the tree would fold up
 * under the reader as they clicked.
 *
 * And in dev the editor is opened by the server rather than by following the href.
 * An `<iframe sandbox>` without allow-popups/allow-top-navigation cannot hand a
 * custom scheme to the OS at all — which is exactly the sandbox VS Code's Simple
 * Browser uses, so there the `vscode://` href silently does nothing. A same-origin
 * fetch is unaffected. The href stays on the element regardless: it is what
 * copy-link yields, and following it is still the fallback if the request fails.
 */
/** Anchors whose click handler is bound; a second pass over the same page must not bind another. */
const wired = new WeakSet<HTMLAnchorElement>();

const wireClick = (anchor: HTMLAnchorElement, address: string, viaDevServer: boolean): void => {
  if (wired.has(anchor)) return;
  wired.add(anchor);
  anchor.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!viaDevServer) return;
    event.preventDefault();
    void openViaDevServer(address).then((ok) => {
      if (!ok) globalThis.location.assign(anchor.href);
    });
  });
};

/**
 * Give every source button on the page an href. No-ops without issuing a
 * request when the page has none (e.g. a forest of anonymous subtrees).
 */
export const initSourceLinks = async (baseUrl: string, root: Element = document.body): Promise<void> => {
  const buttons = [...root.querySelectorAll<HTMLAnchorElement>(SELECTOR)];
  if (buttons.length === 0) return;

  let map: SourceMap;
  try {
    const response = await fetch(`${baseUrl}source-map.json`);
    if (!response.ok) throw new Error(`source-map.json (${response.status})`);
    map = (await response.json()) as SourceMap;
  } catch (error) {
    // Leaving every button href-less is the graceful degradation: CSS hides
    // them, so the headers look exactly as they did before the feature.
    console.warn("source map unavailable; source buttons stay hidden", error);
    return;
  }

  const target = templateFor(map);
  if (target === null) return; // no code host configured, and not a dev server
  const viaDevServer = target.root !== "";

  for (const anchor of buttons) {
    const address = anchor.dataset["sourceUri"]?.trim();
    if (!address) continue;
    const entry = entryFor(map, address);
    if (!entry) continue; // an address the map does not know: no button, no dead link
    const [file, line] = entry;
    anchor.href = fill(target.template, { root: target.root, path: file, line: String(line) });
    anchor.title = `Open ${file}:${line}`;
    anchor.setAttribute("aria-label", `Open the source of this tree, ${file} line ${line}`);
    wireClick(anchor, address, viaDevServer);
  }
};
