import { createHash } from "node:crypto";
import * as path from "node:path";
import { fileHash } from "./file-hash";

/**
 * SHA-256 over the sorted `(relative-path, content-hash)` pairs of every file
 * in `paths`: stable across machines and OS path separators (POSIX slashes in
 * the path part). Each content hash comes from file-hash.ts, which reads a
 * file only when its size or mtime changed.
 *
 * Returns a hex digest. Use `hashShort` for log display.
 */
export const hashFiles = async (
  root: string,
  paths: readonly string[],
): Promise<string> => {
  const h = createHash("sha256");
  const sorted = [...paths].sort();
  for (const abs of sorted) {
    const rel = path.relative(root, abs).split(path.sep).join("/");
    // Skip vanished files: they are seen again next run.
    const content = await fileHash(root, abs);
    if (content === null) continue;
    h.update(rel);
    h.update("\0");
    h.update(content);
    h.update("\0\0");
  }
  return h.digest("hex");
};

export const hashShort = (hex: string): string => hex.slice(0, 12);
