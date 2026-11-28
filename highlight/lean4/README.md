# Lean 4 TextMate grammars

`lean4.json` (`source.lean4`) and `lean4-markdown.json` (`source.lean4.markdown`) are the grammars the Lean 4 VS Code extension ships, copied unchanged from [leanprover/vscode-lean4 at 01a7fc9](https://github.com/leanprover/vscode-lean4/tree/01a7fc91b5618c23584061f4cc969112b5272867/vscode-lean4/syntaxes). They are Apache-2.0 licensed (`LICENSE`, from the same commit).

`theme/dev/javascript-source/lean-highlight.ts` loads both into Shiki to highlight `lean` code blocks. Both are needed: the `--`, `/-- -/` and `/-! -/` comment rules include `source.lean4.markdown`, and without it `--` comments are not recognised at all. Shiki's own bundled `lean` grammar is an older copy of `lean4.json` alone, so it is not used.

To update, run `just lean-grammar <commit>` with a commit of vscode-lean4, then change the commit in this file.
