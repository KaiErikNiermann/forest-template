/**
 * Tests for address → (file, line) resolution, the lookup behind the
 * "open this tree's source" button.
 * Run: `pnpm exec tsx --test scripts/build/source-links/__tests__/locate.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { locateAll, locationsInSource } from "../locate";
import {
  deriveHost,
  editorCommand,
  deriveHostFromRemote,
  editorTemplate,
  forestUrl,
  hostTemplate,
} from "../config";

const at = (src: string, addr: string, rel = "trees/F.tree"): [string, number] | null => {
  const loc = locationsInSource(src, rel).get(addr);
  return loc ? [loc.file, loc.line] : null;
};

test("a file tree's address is its basename, at line 1", () => {
  assert.deepEqual(at("\\title{Hi}\n", "f"), ["trees/F.tree", 1]);
  assert.deepEqual(
    at("\\title{Hi}\n", "church-1940", "trees/references/church-1940.tree"),
    ["trees/references/church-1940.tree", 1],
  );
});

test("a top-level subtree resolves to the line its backslash is on", () => {
  const src = [String.raw`\title{Parent}`, "", String.raw`\subtree[A]{`, String.raw`  \p{body}`, "}"].join("\n");
  assert.deepEqual(at(src, "a"), ["trees/F.tree", 3]);
});

test("a nested subtree resolves to its own line, not its parent's", () => {
  const src = [
    String.raw`\title{Parent}`, // 1
    String.raw`\subtree[A]{`, //   2
    String.raw`  \p{outer}`, //    3
    String.raw`  \subtree[B]{`, // 4
    String.raw`    \p{inner}`, //  5
    "  }", //             6
    "}", //               7
    String.raw`\subtree[C]{}`, //  8
  ].join("\n");
  assert.deepEqual(at(src, "a"), ["trees/F.tree", 2]);
  assert.deepEqual(at(src, "b"), ["trees/F.tree", 4]);
  assert.deepEqual(at(src, "c"), ["trees/F.tree", 8]);
});

test(String.raw`an indented subtree is found, and its line is the one the \subtree sits on`, () => {
  const src = [String.raw`\title{P}`, "\t  \\subtree[A]{ \\p{x} }"].join("\n");
  assert.deepEqual(at(src, "a"), ["trees/F.tree", 2]);
});

test(String.raw`a subtree inside a \startverb body is not a declaration`, () => {
  const src = [
    String.raw`\title{P}`,
    String.raw`\startverb`,
    String.raw`\subtree[FAKE]{`,
    String.raw`\stopverb`,
    String.raw`\subtree[REAL]{}`,
  ].join("\n");
  assert.equal(at(src, "fake"), null);
  assert.deepEqual(at(src, "real"), ["trees/F.tree", 5]);
});

test("a subtree hidden behind a % comment is not a declaration", () => {
  const src = [String.raw`\title{P}`, String.raw`% \subtree[GHOST]{`, String.raw`\subtree[REAL]{}`].join("\n");
  assert.equal(at(src, "ghost"), null);
  assert.deepEqual(at(src, "real"), ["trees/F.tree", 3]);
});

test("addresses are keyed case-folded, as the compiler folds them", () => {
  // 008j and 008J are the same address on disk (URI_util.ml), so either
  // spelling in a tree resolves to the one location.
  const found = locationsInSource("\\subtree[008J]{}\n", "trees/008j.tree");
  assert.deepEqual([...found.keys()].sort(), ["008j"]);
  assert.deepEqual(found.get("008j"), { file: "trees/008j.tree", line: 1 });
});

test("locateAll merges files in a stable order and keeps the first claim", () => {
  const all = locateAll([
    { relPath: "trees/B.tree", source: "\\subtree[X]{}\n" },
    { relPath: "trees/A.tree", source: "\\p{no subtrees}\n" },
  ]);
  assert.deepEqual([...all.keys()].sort(), ["a", "b", "x"]);
  assert.deepEqual(all.get("x"), { file: "trees/B.tree", line: 1 });
});

// --- host / editor configuration --------------------------------------------

test("a git remote yields the repo web root with its exact owner case", () => {
  assert.deepEqual(deriveHostFromRemote("https://github.com/KaiErikNiermann/notes.git", "main"), {
    kind: "github",
    url: "https://github.com/KaiErikNiermann/notes",
    ref: "main",
  });
  assert.deepEqual(deriveHostFromRemote("git@github.com:KaiErikNiermann/notes.git", "main"), {
    kind: "github",
    url: "https://github.com/KaiErikNiermann/notes",
    ref: "main",
  });
});

test("non-GitHub forges are recognised and get their own anchor shape", () => {
  assert.equal(hostTemplate(deriveHostFromRemote("https://gitlab.com/u/r.git", "main")),
    "https://gitlab.com/u/r/-/blob/main/{path}#L{line}");
  assert.equal(hostTemplate(deriveHostFromRemote("https://codeberg.org/u/r", "main")),
    "https://codeberg.org/u/r/src/branch/main/{path}#L{line}");
  assert.equal(hostTemplate(deriveHostFromRemote("https://git.sr.ht/~u/r", "main")),
    "https://git.sr.ht/~u/r/tree/main/item/{path}#L{line}");
});

test("an unknown forge (and a junk remote) yields no host, not a broken link", () => {
  assert.equal(deriveHostFromRemote("https://example.com/u/r.git", "main"), null);
  assert.equal(deriveHostFromRemote("not a url", "main"), null);
  assert.equal(hostTemplate(null), null);
});

test("a github.io Pages url is the fallback repo inference", () => {
  assert.deepEqual(deriveHost("https://kaierikniermann.github.io/notes/", "main"), {
    kind: "github",
    url: "https://github.com/kaierikniermann/notes",
    ref: "main",
  });
  // A custom domain or a pathless url names no repository.
  assert.equal(deriveHost("http://localhost/", "main"), null);
  assert.equal(deriveHost("https://notes.example.com/", "main"), null);
  assert.equal(deriveHost(null, "main"), null);
});

test("forestUrl reads the url forester itself reads", () => {
  assert.equal(forestUrl('[forest]\nurl = "https://x.github.io/n/" # comment\n'),
    "https://x.github.io/n/");
  assert.equal(forestUrl("[forest]\nhome = \"index\"\n"), null);
});

test("editor templates carry the absolute-root placeholder VS Code requires", () => {
  assert.equal(editorTemplate("vscode"), "vscode://file{root}/{path}:{line}:1");
  assert.equal(editorTemplate("zed"), "zed://file{root}/{path}:{line}");
  assert.equal(editorTemplate({ template: "x://{path}" }), "x://{path}");
});

test("editorCommand gives an argv, never a shell string", () => {
  // argv form is what keeps the endpoint injection-proof: a path with a space or a
  // semicolon is one argument, not two commands.
  assert.deepEqual(editorCommand("vscode", "/w/my forest/trees/00E0.tree", 99),
    ["code", "--reuse-window", "--goto", "/w/my forest/trees/00E0.tree:99:1"]);
  assert.deepEqual(editorCommand("cursor", "/w/t.tree", 7),
    ["cursor", "--reuse-window", "--goto", "/w/t.tree:7:1"]);
  // zed takes the position in the path and has no reuse-window flag.
  assert.deepEqual(editorCommand("zed", "/w/t.tree", 7), ["zed", "/w/t.tree:7"]);
  // A custom URI template names no command, so the server cannot launch anything.
  assert.equal(editorCommand({ template: "x://{path}" }, "/w/t.tree", 7), null);
});
