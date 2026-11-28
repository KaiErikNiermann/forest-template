import test from "node:test";
import assert from "node:assert/strict";

import { matchByMarkup } from "../figure-carry";

test("pairs figures with identical built markup", () => {
  const pairs = matchByMarkup(["<a>", "<b>"], ["<b>", "<a>"]);
  assert.deepEqual([...pairs], [[0, 1], [1, 0]]);
});

test("leaves a changed figure unpaired", () => {
  const pairs = matchByMarkup(["<a>", "<b>"], ["<a>", "<b changed>"]);
  assert.deepEqual([...pairs], [[0, 0]]);
});

test("pairs identical figures off in document order, each fresh one once", () => {
  const pairs = matchByMarkup(["<a>", "<a>", "<a>"], ["<a>", "<a>"]);
  assert.deepEqual([...pairs], [[0, 0], [1, 1]]);
});

test("no figures, no pairs", () => {
  assert.equal(matchByMarkup([], []).size, 0);
});
