/**
 * quiver-source.ts — reading a q.uiver diagram out of a figure's source text,
 * and writing an edited one back into it.
 *
 * A diagram in a tree is quiver's tikz-cd export inside a figure macro, with
 * quiver's share URL kept beside it in one of three places, all seen in the
 * forest:
 *
 *   \texfig{ % https://q.uiver.app/#q=… \n \[\begin{tikzcd}…\end{tikzcd}\] }
 *   \ltexfig{https://q.uiver.app/#q=…}{ \[\begin{tikzcd}…\end{tikzcd}\] }
 *   \ltexfig{ % https://q.uiver.app/#q=… }{ … }
 *
 * The `#q=` payload is quiver's own lossless encoding of the diagram (base64 of
 * a version-0 JSON array, vendor/quiver/src/quiver.mjs, `base64.export`), so it
 * is what the editor loads. It does not carry the tikz-cd separation options,
 * which is why the original `[column sep=…]` is kept unless the edit sets its
 * own. A diagram with no payload is loaded through quiver's tikz-cd parser,
 * which its author calls heuristic (vendor/quiver/src/parser.mjs:7-14).
 *
 * Saving replaces only the `\begin{tikzcd}…\end{tikzcd}` body, re-indented to
 * the surrounding source, and every stored quiver URL; everything else in the
 * span is left as written. Pure: shared by the dev editor and its tests.
 */

/** The canonical home of a diagram's share URL, whatever served the editor. */
export const QUIVER_ORIGIN = "https://q.uiver.app/";

const ENV_RE = /\\begin\{tikzcd\}[\s\S]*?\\end\{tikzcd\}/g;
const URL_RE = /https:\/\/q\.uiver\.app\/[^\s{}]*/g;
const PAYLOAD_RE = /[#&]q=([A-Za-z0-9+/=]+)/;

export interface QuiverSource {
  /** String offsets of `\begin{tikzcd}…\end{tikzcd}` within the text. */
  readonly start: number;
  readonly end: number;
  /** The environment's option list as written (`[column sep=small]`), or null. */
  readonly options: string | null;
  /** The first stored `#q=` payload, or null when the diagram has none. */
  readonly payload: string | null;
}

const optionsOf = (env: string): string | null => /^\\begin\{tikzcd\}(\[[^\]]*\])/.exec(env)?.[1] ?? null;

/** The diagram in a figure's source, or null when it holds no tikz-cd or more than one. */
export const parseQuiverSource = (text: string): QuiverSource | null => {
  const envs = [...text.matchAll(ENV_RE)];
  if (envs.length !== 1) return null;
  const env = envs[0]!;
  const payload = [...text.matchAll(URL_RE)]
    .map((m) => PAYLOAD_RE.exec(m[0])?.[1])
    .find((p) => p !== undefined) ?? null;
  return { start: env.index, end: env.index + env[0].length, options: optionsOf(env[0]), payload };
};

export const quiverUrl = (payload: string): string => `${QUIVER_ORIGIN}#q=${payload}`;

export interface QuiverExport {
  readonly payload: string;
  /** `\begin{tikzcd}…\end{tikzcd}`, without quiver's `\[ \]` or standalone wrapper. */
  readonly env: string;
}

/**
 * The payload and environment from quiver's tikz-cd export, which is
 * `% <share URL>` on the first line and the diagram after it.
 */
export const parseQuiverExport = (data: string): QuiverExport | null => {
  const payload = PAYLOAD_RE.exec(data.split("\n", 1)[0] ?? "")?.[1];
  const env = data.match(ENV_RE);
  return payload === undefined || env?.length !== 1 ? null : { payload, env: env[0] };
};

/** quiver indents rows with tabs; the tree's own indentation is spaces. */
const INDENT_UNIT = "  ";

const reindent = (env: string, base: string): string =>
  env
    .split("\n")
    .map((line, i) => (i === 0 ? line : base + line.replace(/^\t*/, (tabs) => INDENT_UNIT.repeat(tabs.length))))
    .join("\n");

/**
 * `text` with the diagram replaced by `edit`: the tikz-cd body (keeping the
 * original options when the export has none), and every stored share URL. A
 * diagram that had no URL gets one as a `%` comment on the line before it.
 */
export const applyQuiverEdit = (text: string, source: QuiverSource, edit: QuiverExport): string => {
  const lineStart = text.lastIndexOf("\n", source.start - 1) + 1;
  const base = /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? "";
  let env = edit.env;
  if (source.options !== null && optionsOf(env) === null) {
    env = env.replace(/^\\begin\{tikzcd\}/, () => String.raw`\begin{tikzcd}` + source.options);
  }
  const url = quiverUrl(edit.payload);
  const before = text.slice(0, source.start);
  const after = text.slice(source.end);
  const replaced = `${before}${reindent(env, base)}${after}`;
  if (text.search(URL_RE) !== -1) return replaced.replace(URL_RE, () => url);
  return `${replaced.slice(0, lineStart)}${base}% ${url}\n${replaced.slice(lineStart)}`;
};
