import assert from "node:assert/strict";
import { test } from "node:test";
import { applyQuiverEdit, parseQuiverExport, parseQuiverSource, quiverUrl } from "../quiver-source";

// The three ways the forest keeps quiver's URL, abbreviated from 002m, 002w and 004n.
const COMMENT_IN_BODY = String.raw`\texfig{
          % https://q.uiver.app/#q=OLD=
          \[\begin{tikzcd}[column sep=small]
            x && y
            \arrow["f", from=1-1, to=1-3]
          \end{tikzcd}\]
        }`;
const URL_ARGUMENT = String.raw`\ltexfig{https://q.uiver.app/#q=OLD=}{
  \[\begin{tikzcd}
    X & Y
  \end{tikzcd}\]
}`;
const NO_URL = String.raw`\texfig{
  \begin{tikzcd}
    1 \arrow[r, "0"] & \N
  \end{tikzcd}
}`;

// quiver's own export: URL line, then the diagram, rows indented with tabs.
const EXPORT = String.raw`% https://q.uiver.app/#q=NEW+/=
\[\begin{tikzcd}
	x && y && z
	\arrow["f", from=1-1, to=1-3]
\end{tikzcd}\]`;

test("a figure's diagram, options and stored payload are found", () => {
  const source = parseQuiverSource(COMMENT_IN_BODY);
  assert.ok(source);
  assert.equal(source.options, "[column sep=small]");
  assert.equal(source.payload, "OLD=");
  assert.ok(COMMENT_IN_BODY.slice(source.start, source.end).startsWith(String.raw`\begin{tikzcd}`));
  assert.ok(COMMENT_IN_BODY.slice(source.start, source.end).endsWith(String.raw`\end{tikzcd}`));
  assert.equal(parseQuiverSource(NO_URL)?.payload, null);
});

test("text with no diagram, or two, is not a quiver figure", () => {
  assert.equal(parseQuiverSource(String.raw`\texfig{\begin{tikzpicture}\end{tikzpicture}}`), null);
  assert.equal(parseQuiverSource(String.raw`\begin{tikzcd}a\end{tikzcd} \begin{tikzcd}b\end{tikzcd}`), null);
});

test("quiver's export splits into payload and environment", () => {
  assert.deepEqual(parseQuiverExport(EXPORT), {
    payload: "NEW+/=",
    env: "\\begin{tikzcd}\n\tx && y && z\n\t\\arrow[\"f\", from=1-1, to=1-3]\n\\end{tikzcd}",
  });
  assert.equal(parseQuiverExport(String.raw`\begin{tikzcd}\end{tikzcd}`), null, "no URL line");
});

test("an edit replaces the body and the stored URL, re-indented, keeping the original options", () => {
  const source = parseQuiverSource(COMMENT_IN_BODY)!;
  assert.equal(applyQuiverEdit(COMMENT_IN_BODY, source, parseQuiverExport(EXPORT)!), String.raw`\texfig{
          % https://q.uiver.app/#q=NEW+/=
          \[\begin{tikzcd}[column sep=small]
            x && y && z
            \arrow["f", from=1-1, to=1-3]
          \end{tikzcd}\]
        }`);
});

test("a URL given as the macro argument is updated in place", () => {
  const source = parseQuiverSource(URL_ARGUMENT)!;
  const out = applyQuiverEdit(URL_ARGUMENT, source, parseQuiverExport(EXPORT)!);
  assert.ok(out.startsWith(String.raw`\ltexfig{https://q.uiver.app/#q=NEW+/=}{`));
  assert.ok(!out.includes("OLD="));
});

test("a diagram with no URL gets one as a comment above it", () => {
  const source = parseQuiverSource(NO_URL)!;
  const out = applyQuiverEdit(NO_URL, source, parseQuiverExport(EXPORT)!);
  assert.ok(out.startsWith(`\\texfig{\n  % ${quiverUrl("NEW+/=")}\n  \\begin{tikzcd}\n    x && y && z`), out);
});

test("options chosen in quiver win over the original ones", () => {
  const source = parseQuiverSource(COMMENT_IN_BODY)!;
  const exported = parseQuiverExport(EXPORT.replace(String.raw`\begin{tikzcd}`, String.raw`\begin{tikzcd}[sep=large]`))!;
  const out = applyQuiverEdit(COMMENT_IN_BODY, source, exported);
  assert.ok(out.includes(String.raw`\begin{tikzcd}[sep=large]`));
  assert.ok(!out.includes("column sep=small"));
});
