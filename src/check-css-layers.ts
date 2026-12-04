/*
 * check-css-layers — the guard for the one CSS hazard no linter can see.
 *
 * Every file under theme/css/ is filed into a cascade layer by the `layer(…)`
 * on its @import in theme/css/index.css, not by anything inside the file. That
 * keeps index.css readable as an architecture document, at the cost that a file
 * imported without `layer(…)` lands UNLAYERED — and an unlayered rule beats
 * every layered one regardless of specificity. Forgetting the annotation on a
 * new import therefore silently promotes it above the whole stylesheet, which
 * is the failure mode theme/css/layers.css warns about at length.
 *
 * `@eslint/css`'s use-layers rule cannot check this: it reads one file at a
 * time and never sees the import that files it. So this does, plus the three
 * other things that must hold for the layer scheme to mean anything:
 *
 *   1. every @import in index.css carries layer(…), except the one deliberate
 *      unlayered file (features/verso.css — see its header),
 *   2. every layer named is one declared in layers.css,
 *   3. every .css file under theme/css/ is actually imported.
 *
 * Run by `pnpm run check`, so a missing annotation fails before it ships.
 */
import * as fsp from "node:fs/promises";
import * as path from "node:path";

/** Imported without layer(), deliberately: it must beat the unlayered Verso sheets. */
const UNLAYERED_BY_DESIGN = new Set(["./features/verso.css"]);

/** Not imported by index.css: layers.css is imported bare, katex.min.css lives elsewhere. */
const NOT_A_LAYERED_IMPORT = new Set(["layers.css", "index.css"]);

const IMPORT = /@import\s+url\(\s*"([^"]+)"\s*\)\s*(?:layer\(\s*([a-z-]+)\s*\))?\s*;/g;
const LAYER_STATEMENT = /@layer\s+([^;{]+);/;

/** The layer names layers.css declares, in cascade order. */
function declaredLayers(source: string): ReadonlySet<string> {
  const names = LAYER_STATEMENT.exec(source)?.[1] ?? "";
  return new Set(names.split(",").map((n) => n.trim()).filter(Boolean));
}

/** Check one @import's layer annotation against the declared set. */
function checkImport(specifier: string, layer: string | undefined, declared: ReadonlySet<string>): string | null {
  if (!layer) {
    if (UNLAYERED_BY_DESIGN.has(specifier)) return null;
    return (
      `${specifier} is imported without layer(…), so it beats every layered rule. ` +
      `Add the layer it belongs in, or add it to UNLAYERED_BY_DESIGN with a reason.`
    );
  }
  if (UNLAYERED_BY_DESIGN.has(specifier)) {
    return `${specifier} is listed as unlayered by design but is imported into layer(${layer}).`;
  }
  if (!declared.has(layer)) {
    return `${specifier} is imported into layer(${layer}), which layers.css does not declare.`;
  }
  return null;
}

/** Every .css file under theme/css/, relative to it. */
async function stylesheetsOnDisk(cssDir: string): Promise<readonly string[]> {
  const entries = await fsp.readdir(cssDir, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith(".css"))
    .map((e) => path.relative(cssDir, path.join(e.parentPath, e.name)));
  files.sort();
  return files;
}

async function main(): Promise<number> {
  const root = path.resolve(__dirname, "..");
  const cssDir = path.join(root, "theme", "css");
  const index = await fsp.readFile(path.join(cssDir, "index.css"), "utf8");
  const declared = declaredLayers(await fsp.readFile(path.join(cssDir, "layers.css"), "utf8"));
  if (declared.size === 0) return fail("theme/css/layers.css declares no layers");

  const problems: string[] = [];
  const imported = new Set<string>();

  for (const [, specifier, layer] of index.matchAll(IMPORT)) {
    if (!specifier) continue;
    // Only our own files are layered here; katex.min.css lives outside theme/css.
    if (specifier.startsWith("./")) imported.add(specifier.slice(2));
    if (specifier === "./layers.css") continue;
    const problem = checkImport(specifier, layer, declared);
    if (problem) problems.push(problem);
  }

  for (const file of await stylesheetsOnDisk(cssDir)) {
    if (NOT_A_LAYERED_IMPORT.has(file)) continue;
    if (!imported.has(file)) problems.push(`${file} exists but index.css never imports it — it ships nothing.`);
  }

  if (problems.length > 0) return fail(...problems);
  process.stdout.write(
    `theme/css: ${String(imported.size)} imports, ${String(declared.size)} layers, all accounted for\n`,
  );
  return 0;
}

function fail(...lines: readonly string[]): number {
  for (const line of lines) process.stderr.write(`check-css-layers: ${line}\n`);
  return 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`check-css-layers: ${String(error)}\n`);
    process.exitCode = 1;
  });
