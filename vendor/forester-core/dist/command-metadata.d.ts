/**
 * Per-parameter constraints for BUILT-IN forester commands,
 * expressed in the same `Param` shape as project `%! sig` signatures (sig.ts). The
 * editors' completion and hover, the language server's validator and the notes
 * forest's page editor all consume this,
 * so a builtin's parameter value set lives in exactly one place.
 *
 * These are SOFT constraints (dynamic value sources for completion/hover). Hard
 * checks stay in the hosts: the VS Code language server checks `\date` ISO format,
 * tree-id existence for `\transclude`/`\ref`/… and builtin arity
 * (src/language/forester-validator-checks.ts in vscode-forester).
 */
import type { Param } from './sig.js';
/** Common taxon names; the workspace's own taxons are merged in at resolve time. */
export declare const DEFAULT_TAXONS: readonly string[];
/**
 * Meta keys the forester compiler's own renderers treat specially (frontmatter
 * lines, links, and the three `false`/`lang` switches) — everything else a forest
 * uses is discovered from the forest itself, since nothing declares meta keys.
 * Source: lib/frontend/Htmx_frontmatter.ml and bin/forester/theme/{metadata,tree}.xsl.
 * Ordered by how often they are hand-written rather than machine-generated.
 */
export declare const DEFAULT_META_KEYS: readonly string[];
/**
 * Commands whose builtin parameter list drives completion and hover but NOT the
 * parameter-name inlay hints. `\meta{key}{value}` names its own slots, so labelling
 * them would only add noise to every frontmatter line in a forest. A project
 * `%! sig` for the same command overrides this and restores the hints.
 */
export declare const INLAY_SUPPRESSED_COMMANDS: ReadonlySet<string>;
/** Builtin command → its parameters (first brace arg first), keyed with backslash. */
export declare const BUILTIN_PARAMS: ReadonlyMap<string, readonly Param[]>;
