# @forester/core

Editor-agnostic Forester logic, written once and imported by every host: the VS Code extension, its Langium language server (`src/language/`) and the notes forest's build and page editor.

What it holds:

- `sig.ts`: the `%! sig` macro-signature grammar (`parseSigLine`, `parseMacroSigs`, `flagsOf`, `validateFlags`).
- `command-metadata.ts`: parameter constraints of builtin commands (`BUILTIN_PARAMS`), `DEFAULT_TAXONS` and `DEFAULT_META_KEYS`.
- `meta-keys.ts`: the `\meta{key}` value set from a forest's own usage (`collectMetaKeys`).
- `taxa.ts`: the taxa offered for `\taxon{…}`, the forest's own by use and then the unused defaults (`rankTaxa`, `taxaIn`).

Rules for what goes in: no `vscode`, no file system, no DOM. A host gathers its inputs its own way (a forest query, a scan of tree sources, the open buffer) and passes plain values in. Behaviour that changes what the user sees, such as an ordering, lives here, so every editor shows the same thing.

The package is not published to a registry. Inside this repository it is a pnpm workspace package whose entry point is the TypeScript source. The notes forest vendors a built copy (`dist/` as CommonJS with declarations) with a manifest naming the commit it came from; `just vendor-forester` there rebuilds it, together with a bundle of the language server that its dev server runs for the page editor.

Checks: `pnpm --filter @forester/core test` (unit tests), `pnpm --filter @forester/core check-types` (strict, with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`), and the `.semgrep/core.yml` rules at the repository root, which flag a hand-written copy of the signature parser or the default taxa outside this package.
