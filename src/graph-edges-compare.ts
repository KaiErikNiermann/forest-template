/**
 * Compare the graph edges derived from the evaluated XML against the source
 * scan, over a built forest.
 *
 *   pnpm exec tsx src/graph-edges-compare.ts [BUILT_ROOT] [--json OUT]
 *
 * BUILT_ROOT is a forest checkout with `output/notes/` built (default: the
 * current directory). Nodes come from its `output/notes/graph/data.json` and
 * their source files from `output/notes/source-map.json`. Prints, per edge type, how many edges only
 * the scan finds, only the XML finds, and both find, then examples of each
 * disagreement with the source text that made it (at most 3 per source form).
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { attributeEdges, dedupeEdges, type GraphEdge } from "@forester/core";
import { occurrencesInXml, type XmlOccurrence } from "./build/graph/xml-edges";
import { parseSourceSpan } from "./build/source-span";

interface DataJson {
  readonly nodes: readonly { readonly id: string }[];
  readonly edges: readonly GraphEdge[];
}

/** The source map's entries: each address's file, root-relative, and line (src/build/stages/source-map.ts). */
interface SourceMapJson {
  readonly entries: Readonly<Record<string, readonly [string, number]>>;
}

interface Row {
  readonly scanOnly: GraphEdge[];
  readonly xmlOnly: GraphEdge[];
  readonly weightDiff: GraphEdge[];
  both: number;
}

type Keyed = Pick<GraphEdge, "source" | "target" | "type">;
const key = (e: Keyed): string => `${e.source} ${e.target} ${e.type}`;
const readOr = (file: string): Promise<string | null> => fs.readFile(file, "utf-8").catch(() => null);

const xmlOccurrences = async (root: string, ids: ReadonlySet<string>): Promise<XmlOccurrence[]> =>
  (
    await Promise.all(
      [...ids].map(async (id) => {
        const text = await readOr(path.join(root, "output/notes", id, "index.xml"));
        return text === null ? [] : occurrencesInXml(id, text, (x) => ids.has(x));
      }),
    )
  ).flat();

/** The source text at an `fr:src` span, with its line. */
const sourceAt = async (root: string, src: string | undefined): Promise<string> => {
  const span = src === undefined ? null : parseSourceSpan(src);
  if (span === null) return "(no fr:src)";
  const text = Buffer.from((await readOr(path.join(root, span.file))) ?? "");
  const line = text.subarray(0, span.start).toString().split("\n").length;
  return `${span.file}:${line} ${JSON.stringify(text.subarray(span.start, Math.min(span.end, span.start + 90)).toString())}`;
};

/** The first line of a tree file that mentions `target`: where a scan-only edge probably comes from. */
const firstMention = async (sourcePath: string, target: string): Promise<string> => {
  const lines = ((await readOr(sourcePath)) ?? "").split("\n");
  const at = lines.findIndex((l) => l.includes(target));
  return `"${path.basename(sourcePath)}:${at + 1} ${(lines[at] ?? "").trim().slice(0, 90)}"`;
};

const classify =(scan: readonly GraphEdge[], xml: readonly GraphEdge[]): Record<string, Row> => {
  const scanMap = new Map(scan.map((e) => [key(e), e]));
  const xmlMap = new Map(xml.map((e) => [key(e), e]));
  const rows: Record<string, Row> = {};
  for (const e of [...scan, ...xml]) rows[e.type] ??= { scanOnly: [], xmlOnly: [], weightDiff: [], both: 0 };
  for (const [k, e] of scanMap) {
    const row = rows[e.type];
    const other = xmlMap.get(k);
    if (row === undefined) continue;
    if (other === undefined) row.scanOnly.push(e);
    else {
      row.both += 1;
      if (other.weight !== e.weight) row.weightDiff.push(e);
    }
  }
  for (const [k, e] of xmlMap) if (!scanMap.has(k)) rows[e.type]?.xmlOnly.push(e);
  return rows;
};

const printTable = (rows: Record<string, Row>): void => {
  console.log("\ntype        scan-only  xml-only  both  weight-differs");
  for (const [t, r] of Object.entries(rows)) {
    const cols = [r.scanOnly.length, r.xmlOnly.length, r.both, r.weightDiff.length].map(String);
    console.log(`${t.padEnd(11)} ${cols[0]?.padStart(9)} ${cols[1]?.padStart(9)} ${cols[2]?.padStart(5)} ${cols[3]?.padStart(15)}`);
  }
};

/** `\cite`, `[`, `\link`, …: the form of source text that made an edge. */
const formOf = (text: string): string => /"(\\\\[A-Za-z]+|\[\[|\[)/.exec(text)?.[1] ?? "(other)";

const printExamples = async (
  root: string,
  rows: Record<string, Row>,
  firstSrc: ReadonlyMap<string, string | undefined>,
  paths: ReadonlyMap<string, string>,
): Promise<void> => {
  for (const [t, r] of Object.entries(rows)) {
    for (const [label, list] of [["scan-only", r.scanOnly], ["xml-only", r.xmlOnly], ["weight", r.weightDiff]] as const) {
      if (list.length === 0) continue;
      console.log(`\n${t} ${label} (${list.length}; at most 3 per source form)`);
      const perForm = new Map<string, number>();
      for (const e of list) {
        const where =
          label === "scan-only"
            ? await firstMention(paths.get(e.source) ?? "", e.target)
            : await sourceAt(root, firstSrc.get(key(e)));
        const form = formOf(where);
        perForm.set(form, (perForm.get(form) ?? 0) + 1);
        if ((perForm.get(form) ?? 0) <= 3) console.log(`  ${e.source} -> ${e.target} w=${e.weight}   ${where}`);
      }
      console.log(`  forms: ${[...perForm].map(([f, n]) => `${f} ${n}`).join(", ")}`);
    }
  }
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const jsonAt = args.indexOf("--json");
  const jsonOut = jsonAt === -1 ? null : args[jsonAt + 1];
  const root = path.resolve(args.find((a, i) => !a.startsWith("--") && i !== jsonAt + 1) ?? ".");

  const data = JSON.parse(await fs.readFile(path.join(root, "output/notes/graph/data.json"), "utf-8")) as DataJson;
  const sourceMap = JSON.parse(await fs.readFile(path.join(root, "output/notes/source-map.json"), "utf-8")) as SourceMapJson;
  const nodes = data.nodes.flatMap((n) => {
    const file = sourceMap.entries[n.id]?.[0];
    return file === undefined ? [] : [{ id: n.id, sourcePath: path.join(root, file) }];
  });
  const paths = new Map(nodes.map((n) => [n.id, n.sourcePath]));
  const scan = await attributeEdges(nodes, (p) => fs.readFile(p, "utf-8"));
  const occurrences = await xmlOccurrences(root, new Set(paths.keys()));
  const xml = dedupeEdges(occurrences.map(({ source, target, type }) => ({ source, target, type })));
  const firstSrc = new Map<string, string | undefined>();
  for (const o of occurrences) if (!firstSrc.has(key(o))) firstSrc.set(key(o), o.src);

  const sameAsData = scan.length === data.edges.length && scan.every((e, i) => key(e) === key(data.edges[i] ?? e) && e.weight === data.edges[i]?.weight);
  console.log(`nodes ${data.nodes.length}; scan edges ${scan.length} (same as data.json: ${sameAsData}); xml edges ${xml.length}`);

  const rows = classify(scan, xml);
  printTable(rows);
  await printExamples(root, rows, firstSrc, paths);
  if (jsonOut) await fs.writeFile(jsonOut, JSON.stringify(rows, null, 1));
};

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
