const NEWLINE = /\r\n?/g;

const splitLines = (text: string): string[] => text.replace(NEWLINE, "\n").split("\n");

const trimEmptyEdges = (lines: string[]): string[] => {
  const isBlank = (line: string): boolean => line.trim() === "";
  const start = lines.findIndex((line) => !isBlank(line));
  if (start === -1) return [];
  let end = lines.length;
  while (end > start && isBlank(lines[end - 1] ?? "")) end -= 1;
  return lines.slice(start, end);
};

const getMinimumIndent = (lines: string[]): number => {
  const indents = lines
    .filter((line) => line.trim().length > 0)
    .map((line) => (line.match(/^[ \t]*/) ?? [""])[0].length);
  return indents.length > 0 ? Math.min(...indents) : 0;
};

// A line of white space alone is cleared whatever the indent: it draws nothing,
// and keeping it only when there was no indent to take off made the result
// depend on the other lines.
const removeIndent = (lines: string[], indent: number): string[] => {
  return lines.map((line) => {
    if (line.trim() === "") {
      return "";
    }
    const match = line.match(/^[ \t]*/);
    const currentIndent = match ? match[0].length : 0;
    const sliceAmount = Math.min(indent, currentIndent);
    return line.slice(sliceAmount);
  });
};

/**
 * Strip the blank edge lines and the common indent from a code body.
 *
 * Runs at build time (src/build/render/content.ts, `renderHtml`), so the
 * HTML a visitor first paints already has the final text. Forester keeps the
 * whitespace around a macro body verbatim, so `\codeblock{lean}{\n  x\n}` reaches
 * the page as `<code>\n  x\n</code>`: a leading newline after `<code>` is not
 * dropped by the HTML parser the way one after `<pre>` is, so it paints as a
 * blank first line plus the body's indent.
 */
export const normalizeCodeWhitespace = (textContent = ""): string => {
  if (!textContent) {
    return "";
  }
  const lines = splitLines(textContent);
  const trimmed = trimEmptyEdges(lines);
  if (trimmed.length === 0) {
    return "";
  }
  const minIndent = getMinimumIndent(trimmed);
  const dedented = removeIndent(trimmed, minIndent);
  return dedented.join("\n");
};
