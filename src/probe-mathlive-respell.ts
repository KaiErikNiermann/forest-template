/**
 * What MathLive respells. Sets every formula of the forest's trees into a real
 * MathLive field (the version in package.json, in headless Chromium, with the
 * forest's math macros), reads the value back, diffs the two as TeX tokens and
 * prints each kind of respelling with its count.
 *
 *   pnpm exec tsx src/probe-mathlive-respell.ts [--json OUT] [--trees DIR]
 *
 * Trees are only read.
 */
import { writeFileSync } from "node:fs";
import * as path from "node:path";
import { build } from "esbuild";
import { chromium } from "@playwright/test";
import { forestEditorMacros } from "./build/editor-macros";
import { forestFormulas } from "./lib/formula-corpus";
import { classifyRespellings, type RespellingReport } from "./lib/respelling";

/** Spellings the trees do not hold, to see whether MathLive respells them too (printed, not counted). */
const EXTRA: readonly string[] = [
  String.raw`\frac12`, String.raw`x^\alpha`, String.raw`\sqrt x`, String.raw`\sqrt[3]x`, String.raw`x^2_1`, String.raw`x_1^2`,
  String.raw`\mathbb R^n`, String.raw`\mathbb{R}^{n}`, String.raw`x^{ab}`, String.raw`x''`, String.raw`a \pmod{n}`, String.raw`\vec v`, String.raw`x^n`, String.raw`x^n+1`, String.raw`\R^n`, String.raw`\mathcal R`, String.raw`x^{3}`, String.raw`\F_{2}`, String.raw`f_\mathcal R`, String.raw`x^k`,
];

const ROOT = path.resolve(__dirname, "..");

const arg = (flag: string): string | undefined => {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
};

const bundleMathLive = async (): Promise<string> => {
  const out = await build({
    stdin: { contents: `import { MathfieldElement } from "mathlive"; MathfieldElement.fontsDirectory = null; MathfieldElement.soundsDirectory = null; window.MathfieldElement = MathfieldElement;`, resolveDir: ROOT },
    bundle: true, write: false, format: "iife", platform: "browser", logLevel: "silent",
  });
  return out.outputFiles[0]?.text ?? "";
};

const printReport = (report: RespellingReport): void => {
  console.log(`${report.total} formulas: ${report.total - report.respelled} read back token for token, ${report.respelled} respelled, ${report.settled} of those equal under the rules, ${report.residual} not`);
  for (const c of report.classes) console.log(`${String(c.count).padStart(6)}  needs ${c.name}  e.g. ${c.example}`);
};

const main = async (): Promise<void> => {
  const treesDir = path.resolve(arg("--trees") ?? path.join(ROOT, "trees"));
  const corpus = forestFormulas(treesDir);
  const formulas = [...corpus, ...EXTRA];
  const macros = forestEditorMacros(treesDir);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent("<body></body>");
    await page.addScriptTag({ content: await bundleMathLive() });
    const results = await page.evaluate(({ formulas, macros }) => {
      const Field = (window as unknown as { MathfieldElement: new () => HTMLElement & { value: string; macros: object } }).MathfieldElement;
      // A fresh field per formula, as the editor makes one per click: one field kept across formulas stays in an align environment once a formula has opened one.
      return formulas.map((f) => {
        const field = new Field();
        document.body.append(field);
        field.macros = { ...field.macros, ...macros };
        field.value = f;
        const value = field.value;
        // The editor's case: a character typed at the end, after which MathLive writes the formula back from the edited model.
        (field as unknown as { executeCommand: (c: string) => void }).executeCommand("moveToMathfieldEnd");
        (field as unknown as { insert: (s: string) => boolean }).insert("+y");
        const edited = field.value;
        field.remove();
        return { value, edited };
      });
    }, { formulas: [...formulas], macros });
    const readBack = results.map((r) => r.value);
    const pairs = corpus.map((original, i) => ({ original, readBack: readBack[i] ?? "" }));
    for (const [i, original] of EXTRA.entries()) console.log(`extra  ${original}  ->  ${readBack[corpus.length + i] ?? ""}`);
    console.log("set and read back:");
    printReport(classifyRespellings(pairs));
    const afterEdit = classifyRespellings(corpus.flatMap((original, i) => (original.includes(String.raw`\begin`) ? [] : [{ original: `${original}+y`, readBack: results[i]?.edited ?? "" }])));
    console.log("after typing +y at the end (formulas with an environment left out, where the end is inside it):");
    printReport(afterEdit);
    const outPath = arg("--json");
    if (outPath !== undefined) writeFileSync(outPath, JSON.stringify({ setAndRead: classifyRespellings(pairs), afterEdit }, null, 1));
  } finally {
    await browser.close();
  }
};

void main();
