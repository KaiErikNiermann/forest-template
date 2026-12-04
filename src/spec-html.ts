/**
 * Render a Markdown spec with Mermaid diagrams (docs/prose-editing.md) as one self-contained HTML page:
 * the prose in a reading column, each diagram laid out by ELK and styled like the board fork's Graph view,
 * in a view that zooms and pans (src/dev/spec-html/). Everything is inlined, so the page opens from disk
 * with no server and no network.
 *
 *   tsx src/spec-html.ts docs/prose-editing.md [out.html]   (default: beside the input, .html)
 */
import { readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import * as esbuild from "esbuild";

const ROOT = path.resolve(__dirname, "..");
const PAGE_DIR = path.join(ROOT, "src", "dev", "spec-html");

const escapeHtml = (s: string): string =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The page's script: Mermaid, the ELK layouts and the zoom-pan module, bundled for the browser. */
const pageScript = async (): Promise<string> => {
  const result = await esbuild.build({
    entryPoints: [path.join(PAGE_DIR, "main.ts")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2020",
    minify: true,
    logLevel: "silent",
  });
  const code = result.outputFiles[0]?.text;
  if (code === undefined) throw new Error("esbuild produced no page script");
  // Inlined in a <script>: a literal "</script" in the bundle would end it early.
  return code.replaceAll("</script", String.raw`<\/script`);
};

const render = async (input: string): Promise<string> => {
  const { Marked } = await import("marked");
  const markdown = readFileSync(input, "utf8");
  let figures = 0;
  // Each Mermaid fence becomes a figure before Markdown is parsed (Markdown passes an HTML block through):
  // the source rides along hidden, and main.ts draws it into the stage.
  const withFigures = markdown.replaceAll(/^```mermaid\n([\s\S]*?)\n```$/gm, (_all, source: string) => {
    figures += 1;
    return `<figure class="diagram" id="diagram-${String(figures)}"><div class="zp-view" tabindex="0" aria-label="Diagram ${String(figures)}: drag to pan, Ctrl+wheel or pinch to zoom, double click to fit"><div class="zp-stage"></div></div><pre class="diagram-source">${escapeHtml(source)}</pre></figure>`;
  });
  const body = (await new Marked().parse(withFigures)).replaceAll("<table>", '<div class="table-wrap"><table>').replaceAll("</table>", "</table></div>");
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1] ?? path.basename(input, ".md");
  const css = ["zoompan.css", "page.css"].map((f) => readFileSync(path.join(PAGE_DIR, f), "utf8")).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${css}</style>
</head>
<body>
<div class="topbar"><button id="theme" type="button" title="Switch between light and dark">Theme</button></div>
<main class="page">
${body}
</main>
<script>${await pageScript()}</script>
</body>
</html>
`;
};

const main = async (): Promise<void> => {
  const [input, output] = process.argv.slice(2);
  if (input === undefined) throw new Error("usage: tsx src/spec-html.ts SPEC.md [OUT.html]");
  const out = output ?? input.replace(/\.md$/, "") + ".html";
  writeFileSync(out, await render(input));
  process.stdout.write(`wrote ${out}\n`);
};

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
