/**
 * The backends the build knows. A language joins Twoslash mode by adding its module here;
 * nothing else in the stage or the renderer names a language.
 */

import type { TwoslashBackend } from "./backend";
import { pythonBackend } from "./python";
import { typescriptBackend } from "./typescript";

/** Backends are built on first use: constructing one may load a compiler. */
const factories: readonly (() => TwoslashBackend)[] = [typescriptBackend, () => pythonBackend()];

export interface Registry {
  /** The backend for a block's language, `undefined` when none handles it. */
  readonly forLang: (lang: string) => TwoslashBackend | undefined;
  /** Every backend, for the stage's fingerprint. */
  readonly all: () => readonly TwoslashBackend[];
}

export const createRegistry = (build: readonly (() => TwoslashBackend)[] = factories): Registry => {
  const built = new Map<() => TwoslashBackend, TwoslashBackend>();
  const get = (factory: () => TwoslashBackend): TwoslashBackend => {
    const existing = built.get(factory);
    if (existing !== undefined) return existing;
    const created = factory();
    built.set(factory, created);
    return created;
  };
  return {
    forLang: (lang) => build.map(get).find((b) => b.langs.includes(lang.toLowerCase())),
    all: () => build.map(get),
  };
};
