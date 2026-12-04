/**
 * The plugin interface of Twoslash mode: what a language adds to the build so that
 * its code blocks show types on hover, and nothing else.
 *
 * One generic surface (the twoslash-protocol node format, one renderer in ./render.ts,
 * one popup style in theme/css/features/twoslash.css) and one backend per language.
 * A backend is a small adapter from what the language's tooling reports to those nodes;
 * it never touches HTML.
 */

import type { TwoslashNode } from "twoslash-protocol";

/** A half-open range `[start, end)` of UTF-16 offsets in a string. */
export type OffsetRange = readonly [start: number, end: number];

/** A snippet wrapped so a fragment type-checks, and where the author's own text sits inside the wrapper. */
export interface Scaffolded {
  readonly code: string;
  /** The author's text within `code`. Nodes outside it are dropped, and the rest are moved back by `visible[0]`. */
  readonly visible: OffsetRange;
}

/** What a backend reports about a snippet. */
export interface BackendResult {
  /** The text to show. It is the input unless the backend's own notation (Twoslash's `// ---cut---`) removed some. */
  readonly code: string;
  /** hover, query, error and completion nodes with offsets into `code`; see `cleanSpans` for what a hover may be. */
  readonly nodes: readonly TwoslashNode[];
  /** One line per problem the backend reported, for the build log. The nodes already carry them as error lines. */
  readonly errors: readonly string[];
}

export interface TwoslashBackend {
  /** Names the backend in the cache key and in the log. */
  readonly id: string;
  /** The versions of what produces the nodes (the compiler, the language server), so an upgrade re-runs every snippet. */
  readonly version: string;
  /** Bumped by hand when `scaffold` changes what it wraps; part of the cache key. `"none"` without a scaffold. */
  readonly scaffoldVersion: string;
  /** The languages (the `language-X` of a block, lower case) this backend handles. */
  readonly langs: readonly string[];
  /** A best-effort wrapper (imports, a module or crate around a fragment); absent when the language needs none. */
  scaffold?(code: string): Scaffolded;
  /** Type-check `code` (already scaffolded) and report nodes. Rejects when the tooling fails, which leaves a plain block. */
  run(code: string, lang: string): Promise<BackendResult>;
}
