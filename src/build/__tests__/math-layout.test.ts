import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { indexAddresses, locate } from "../math-layout/sources";

describe("math-layout address index", () => {
  const files = [
    {
      relPath: "trees/00JC.tree",
      text: [
        String.raw`\title{Algebra}`,
        String.raw`\subtree[00JD]{`,
        String.raw`  \title{expanding}`,
        "}",
      ].join("\n"),
    },
    { relPath: "trees/0012.tree", text: String.raw`\title{Older note}` },
  ];

  it("claims an address from the filename", () => {
    assert.deepEqual(locate(indexAddresses(files), "00JC"), { file: "trees/00JC.tree", line: 1 });
  });

  it("claims an address from an inline subtree, with its line", () => {
    assert.deepEqual(locate(indexAddresses(files), "00JD"), { file: "trees/00JC.tree", line: 2 });
  });

  it("resolves case-insensitively, as forester compares addresses", () => {
    // The regression this guards: the probe matches a page slug written
    // `[00JD]` against an index keyed by folded address. A case-sensitive
    // lookup silently drops every uppercase-addressed tree from the check.
    assert.deepEqual(locate(indexAddresses(files), "00jd"), { file: "trees/00JC.tree", line: 2 });
    assert.deepEqual(locate(indexAddresses(files), "0012"), { file: "trees/0012.tree", line: 1 });
  });

  it("returns null for an address no tree claims", () => {
    assert.equal(locate(indexAddresses(files), "graph"), null);
  });
});
