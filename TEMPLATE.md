# forest-template

A [copier](https://copier.readthedocs.io/) template for
[Forester](https://www.jonmsterling.com/forester/) forests. It carries the
*generic* half of a notes forest — the TS build pipeline, theme, macros, tooling
and CI — so a new forest starts with all of that in place and can pull later
improvements with a merge.

## Scaffold a new forest

```sh
pipx install copier          # or: uv tool install copier
copier copy gh:KaiErikNiermann/forest-template my-forest
cd my-forest && pnpm install
```

Copier prompts for the forest name, author, institution, position and site URL,
then renders `forest.toml`, `package.json`, `README.md` and the landing
`trees/index.tree` from those answers.

## Pull template updates into an existing forest

```sh
cd my-forest
copier update
```

Copier does a 3-way merge against the template commit recorded in
`.copier-answers.yml`, so upstream build/theme changes land without clobbering
your notes or local edits.

## How this repo is maintained

This template is **not** edited by hand for the generic files. It is a
projection of the source forest (`KaiErikNiermann/notes`): the generic file-set
defined in that repo's `scripts/template-manifest.ts` is mirrored here by
`scripts/sync-template.ts`:

```sh
# in the source forest
just sync-template ../forest-template --dry-run   # preview
just sync-template ../forest-template             # mirror + prune
```

The sync records every file it writes in `.sync-manifest.json` and prunes files
that are no longer emitted. Files this repo owns by hand — `copier.yml`,
`.copier-answers.yml.jinja`, the scaffold stubs (`trees/index.tree.jinja`,
`references.bib`, `.gitignore`, `README.md.jinja`) and this `TEMPLATE.md` — are
never in that manifest, so the sync never touches them.

**To change the build pipeline or theme:** edit the source forest, then re-sync.
**To change scaffolding/prompts:** edit the hand-owned files here directly.
