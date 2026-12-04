/**
 * source-links/config.ts — where a tree's source can be opened, and how.
 *
 * The build resolves two template strings and ships them in
 * `output/notes/source-map.json`; the client only substitutes into them. Keeping
 * the tables here rather than in the browser bundle means adding a forge or an
 * editor never touches shipped JS, and a forest built from forest-template gets
 * a working `host` with no configuration at all.
 *
 * Placeholders: `{path}` (repo-relative, e.g. `trees/00E0.tree`), `{line}`
 * (1-based) and, for editors only, `{root}` — the absolute checkout path, which
 * the dev server hands over at serve time and which therefore never appears in
 * published output.
 */

/** Line-anchor shapes differ per forge; these are the four that have one. */
export type HostKind = "github" | "gitlab" | "gitea" | "sourcehut";

const HOST_TEMPLATES: Readonly<Record<HostKind, string>> = {
  github: "{url}/blob/{ref}/{path}#L{line}",
  gitlab: "{url}/-/blob/{ref}/{path}#L{line}", // note: ranges are #L1-9, not #L1-L9
  gitea: "{url}/src/branch/{ref}/{path}#L{line}", // also Codeberg
  sourcehut: "{url}/tree/{ref}/item/{path}#L{line}",
};

/**
 * VS Code and its forks need an ABSOLUTE path and the `:line:col` suffix — a
 * `#L12` fragment is ignored, and a `~` path does not resolve.
 */
const EDITOR_TEMPLATES: Readonly<Record<EditorKind, string>> = {
  vscode: "vscode://file{root}/{path}:{line}:1",
  "vscode-insiders": "vscode-insiders://file{root}/{path}:{line}:1",
  cursor: "cursor://file{root}/{path}:{line}:1",
  windsurf: "windsurf://file{root}/{path}:{line}:1",
  zed: "zed://file{root}/{path}:{line}",
};

export type EditorKind = "vscode" | "vscode-insiders" | "cursor" | "windsurf" | "zed";

export interface HostSpec {
  readonly kind: HostKind;
  /** Repository web root, no trailing slash — `https://github.com/you/notes`. */
  readonly url: string;
  /** Branch or tag the published site is built from. */
  readonly ref: string;
}

export interface SourceLinksConfig {
  /** `"auto"` derives a GitHub repo from forest.toml's url; `null` disables prod links. */
  readonly host: HostSpec | "auto" | null;
  readonly editor: EditorKind | { readonly template: string };
}

/**
 * The forest's own settings. `host: "auto"` is what keeps forest-template
 * zero-config — override with an explicit HostSpec for a self-hosted forge, or
 * `null` to publish no source links at all.
 */
export const SOURCE_LINKS: SourceLinksConfig = {
  host: "auto",
  editor: "vscode",
};

/** `url = "…"` out of forest.toml — the same read server.ts:29-37 does. */
export const forestUrl = (toml: string): string | null =>
  /^\s*url\s*=\s*["']([^"']*)["']/m.exec(toml)?.[1] ?? null;

/** Which forge a hostname belongs to, or null when it has no known line anchor. */
const hostKindOf = (hostname: string): HostKind | null => {
  const h = hostname.toLowerCase();
  if (h === "github.com") return "github";
  if (h === "gitlab.com" || h.startsWith("gitlab.")) return "gitlab";
  if (h === "codeberg.org" || h.startsWith("gitea.")) return "gitea";
  if (h === "git.sr.ht") return "sourcehut";
  return null;
};

/**
 * The git remote is the best source of a repository's web root: it has the
 * owner's exact capitalisation (which a lowercased Pages hostname cannot
 * recover) and it identifies non-GitHub forges too. Handles both URL remotes
 * and the scp-like `git@host:owner/repo.git` form.
 */
export const deriveHostFromRemote = (remote: string, ref: string): HostSpec | null => {
  const trimmed = remote.trim();
  const scp = /^[^@/]+@([^:]+):(.+)$/.exec(trimmed);
  const [hostname, repoPath] = scp
    ? [scp[1]!, scp[2]!]
    : (() => {
      try {
        const u = new URL(trimmed);
        return [u.hostname, u.pathname.replace(/^\//, "")] as const;
      } catch {
        return ["", ""] as const;
      }
    })();
  const kind = hostname === "" ? null : hostKindOf(hostname);
  const slug = repoPath.replace(/\.git$/, "").replace(/\/+$/, "");
  if (kind === null || slug === "") return null;
  return { kind, url: `https://${hostname}/${slug}`, ref };
};

/**
 * Fallback when there is no usable remote: a GitHub Pages URL names its own
 * repository, `https://<user>.github.io/<repo>/` being published from
 * `github.com/<user>/<repo>`. Case is lost (hostnames are case-insensitive), but
 * GitHub resolves an owner/repo of any case, so the link still lands.
 */
export const deriveHost = (url: string | null, ref: string): HostSpec | null => {
  if (url === null) return null;
  const m = /^https?:\/\/([^./]+)\.github\.io\/([^/]+)\/*$/i.exec(url.trim());
  if (!m) return null;
  return { kind: "github", url: `https://github.com/${m[1]!}/${m[2]!}`, ref };
};

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replaceAll(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

/** The `{path}`/`{line}` template a published page composes its href from. */
export const hostTemplate = (host: HostSpec | null): string | null =>
  host === null
    ? null
    : fill(HOST_TEMPLATES[host.kind], { url: host.url.replace(/\/+$/, ""), ref: host.ref });

/** The `{root}`/`{path}`/`{line}` template the dev server's pages use instead. */
export const editorTemplate = (editor: SourceLinksConfig["editor"]): string =>
  typeof editor === "string" ? EDITOR_TEMPLATES[editor] : editor.template;

/**
 * The same editors, reached by their CLI instead of their URI scheme.
 *
 * A `<iframe sandbox>` without `allow-popups`/`allow-top-navigation` cannot hand a
 * custom scheme to the OS at all, which is exactly the sandbox VS Code's Simple
 * Browser uses — so inside it the `vscode://` href is structurally dead. The dev
 * server therefore offers to launch the editor itself, which is a same-origin
 * request and needs no protocol handoff. Returns a full argv; null when the editor
 * is a custom template, which names no command we could run.
 */
export const editorCommand = (
  editor: SourceLinksConfig["editor"],
  absPath: string,
  line: number,
): readonly string[] | null => {
  if (typeof editor !== "string") return null;
  // zed takes the position in the path argument and has no reuse-window flag.
  if (editor === "zed") return ["zed", `${absPath}:${line}`];
  const bin: Readonly<Record<Exclude<EditorKind, "zed">, string>> = {
    vscode: "code",
    "vscode-insiders": "code-insiders",
    cursor: "cursor",
    windsurf: "windsurf",
  };
  return [bin[editor], "--reuse-window", "--goto", `${absPath}:${line}:1`];
};
