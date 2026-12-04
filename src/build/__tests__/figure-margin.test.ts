/**
 * figure-margin: widenSvg grows an SVG's viewBox, width and height by a margin
 * at the drawing's own scale, and the build stage applies it once, from the SVG
 * dvisvgm wrote, and is cached on a warm build.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { FIGURE_MARGIN_PT, MARGIN_ATTR, hasMargin, widenSvg } from "../figure-margin";
import { runRegistry } from "../executor";
import { figureMargin } from "../stages/figure-margin";
import type { Stage } from "../types";

const dvisvgm = "<?xml version='1.0'?>\n<svg version='1.1' width='120pt' height='60pt' viewBox='10 -20 100 50'>\n<g/></svg>";

const ATTRIBUTE = /\s([\w:-]+)=["']([^"']*)["']/g;
const attr = (svg: string, name: string): string => [...svg.matchAll(ATTRIBUTE)].find((m) => m[1] === name)?.[2] ?? "";

test("a pt-sized SVG grows by the margin on every side at the same scale", () => {
  const out = widenSvg(dvisvgm, 3);
  // 3pt is 4 CSS px; the scale is 120pt/100 = 1.6 px per unit, so the margin is 2.5 units on each side.
  assert.equal(attr(out, "viewBox"), "7.5 -22.5 105 55");
  assert.equal(attr(out, "width"), "126pt");
  assert.equal(attr(out, "height"), "66pt");
  assert.equal(attr(out, MARGIN_ATTR), "3pt");
  assert.ok(out.endsWith("<g/></svg>"), "the body is untouched");
});

test("the scale is the same before and after", () => {
  const out = widenSvg(dvisvgm, 2);
  const box = attr(out, "viewBox").split(" ").map(Number);
  assert.ok(Math.abs(Number.parseFloat(attr(out, "width")) / (box[2] ?? 0) - 1.2) < 1e-5);
  assert.ok(Math.abs(Number.parseFloat(attr(out, "height")) / (box[3] ?? 0) - 1.2) < 1e-5);
});

test("other units convert: a px size takes the margin in px, an in size in inches", () => {
  const px = widenSvg("<svg width='100px' height='50px' viewBox='0 0 100 50'></svg>", 3);
  assert.equal(attr(px, "width"), "108px");
  assert.equal(attr(px, "viewBox"), "-4 -4 108 58");
  const inch = widenSvg("<svg width=\"1in\" height=\"1in\" viewBox=\"0 0 96 96\"></svg>", 54);
  assert.equal(attr(inch, "width"), "2.5in");
  assert.equal(attr(inch, "viewBox"), "-72 -72 240 240");
});

test("an SVG with no width or height widens its viewBox only, in CSS px", () => {
  const out = widenSvg("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 30 20'><path d='M0 0'/></svg>", 3);
  assert.equal(attr(out, "viewBox"), "-4 -4 38 28");
  assert.equal(attr(out, "width"), "");
  assert.equal(attr(out, "height"), "");
});

test("with only a width set, the height axis takes the viewBox as CSS px", () => {
  const out = widenSvg("<svg width='30' viewBox='0 0 30 20'></svg>", 3);
  assert.equal(attr(out, "width"), "38px");
  assert.equal(attr(out, "viewBox"), "-4 -4 38 28");
});

test("an SVG it cannot size is returned unchanged", () => {
  for (const svg of [
    "<svg width='50%' height='20' viewBox='0 0 30 20'></svg>",
    "<svg width='5em' viewBox='0 0 30 20'></svg>",
    "<svg width='30' height='20'></svg>",
    "<svg viewBox='0 0 0 20'></svg>",
    "not an svg",
  ]) assert.equal(widenSvg(svg, 2), svg);
});

test("a widened SVG is not widened twice, and a zero margin changes nothing", () => {
  const once = widenSvg(dvisvgm, 2);
  assert.equal(widenSvg(once, 2), once);
  assert.equal(widenSvg(dvisvgm, 0), dvisvgm);
  assert.ok(hasMargin(once, 2));
  assert.ok(!hasMargin(once, 1));
  assert.ok(!hasMargin(dvisvgm, 2));
});

const NAME = "0123456789abcdef0123456789abcdef.svg";

test("the stage widens published figures from the dvisvgm original, once, and is cached warm", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "figure-margin-"));
  try {
    mkdirSync(path.join(root, "output", "notes"), { recursive: true });
    mkdirSync(path.join(root, "build", "resources"), { recursive: true });
    writeFileSync(path.join(root, "build", "resources", NAME), dvisvgm);
    const published = path.join(root, "output", "notes", NAME);
    const attachment = path.join(root, "output", "notes", "sketch.svg");
    writeFileSync(attachment, dvisvgm);
    // Forester plants the figure; the stub stands in for it (and re-plants on demand).
    let plants = 0;
    const plant: Stage<"forester"> = {
      name: "forester",
      dependsOn: [],
      inputs: ["trees/**/*.tree"],
      outputs: [`output/notes/${NAME}`],
      cacheKey: () => Promise.resolve(String(plants)),
      run: () => {
        writeFileSync(published, dvisvgm);
        return Promise.resolve();
      },
    };
    const first = await runRegistry(root, [plant, figureMargin]);
    assert.deepEqual(first.outcomes.map((o) => o.kind), ["ran", "ran"]);
    assert.equal(readFileSync(published, "utf8"), widenSvg(dvisvgm, FIGURE_MARGIN_PT));
    assert.equal(readFileSync(attachment, "utf8"), dvisvgm, "a tree's own SVG attachment is left alone");

    const warm = await runRegistry(root, [plant, figureMargin]);
    assert.deepEqual(warm.outcomes.map((o) => o.kind), ["cached", "cached"]);

    plants += 1; // forester plants a fresh copy: the margin is applied again, once
    const again = await runRegistry(root, [plant, figureMargin]);
    assert.deepEqual(again.outcomes.map((o) => o.kind), ["ran", "ran"]);
    assert.equal(readFileSync(published, "utf8"), widenSvg(dvisvgm, FIGURE_MARGIN_PT));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
