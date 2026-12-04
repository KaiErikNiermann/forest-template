import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import * as path from "node:path";

/**
 * File content hashes, remembered across builds by size and modification time,
 * as git's index remembers its stat data: a file whose size and mtime (in
 * nanoseconds) are what they were when it was hashed is not read again. The
 * content stays the key, so a file rewritten with the same bytes costs one
 * read and changes nothing downstream.
 *
 * Racily clean files: a write in the same clock tick as the hash, of the same
 * size, would leave size and mtime as they were. So an entry is trusted only
 * when the file's mtime is at least RACY_MS older than the moment it was
 * hashed; younger ones are read again (git's "racy git" rule).
 *
 * Measured on 2026-11-27 (TASK-25.2): a one-formula edit hashed all 620 MB of
 * page HTML in each page stage, about 4.5 s of an 11.5 s build.
 */

interface Entry {
  readonly size: number;
  /** mtime in nanoseconds, as a decimal string (it does not fit a double). */
  readonly mtimeNs: string;
  /** When it was hashed (ms since the epoch). */
  readonly at: number;
  /** sha256 of the content, hex. */
  readonly hash: string;
}

const RACY_MS = 1000;

const memoPath = (root: string): string => path.join(root, "build", ".cache", "file-hashes.json");

/** The memo of one build process: loaded once, saved by `saveFileHashes`. */
let memo: Map<string, Entry> | null = null;
let memoRoot: string | null = null;
let dirty = false;

const load = async (root: string): Promise<Map<string, Entry>> => {
  if (memo !== null && memoRoot === root) return memo;
  memoRoot = root;
  try {
    const raw = JSON.parse(await fsp.readFile(memoPath(root), "utf-8")) as Record<string, Entry>;
    memo = new Map(Object.entries(raw));
  } catch {
    memo = new Map();
  }
  return memo;
};

/** Write the memo back; a no-op when nothing was hashed anew. */
export const saveFileHashes = async (root: string): Promise<void> => {
  if (memo === null || memoRoot !== root || !dirty) return;
  await fsp.mkdir(path.dirname(memoPath(root)), { recursive: true });
  await fsp.writeFile(memoPath(root), JSON.stringify(Object.fromEntries(memo)));
  dirty = false;
};

/** The sha256 (hex) of the file at `abs`, read only when its stat data changed; null when it does not exist. */
export const fileHash = async (root: string, abs: string): Promise<string | null> => {
  const table = await load(root);
  let stat;
  try {
    stat = await fsp.stat(abs, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const size = Number(stat.size);
  const mtimeNs = stat.mtimeNs.toString();
  const known = table.get(abs);
  if (known !== undefined && known.size === size && known.mtimeNs === mtimeNs && Number(stat.mtimeMs) < known.at - RACY_MS) {
    return known.hash;
  }
  const at = Date.now();
  let bytes;
  try {
    bytes = await fsp.readFile(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  table.set(abs, { size, mtimeNs, at, hash });
  dirty = true;
  return hash;
};

/** Forget the memo held in this process (tests). */
export const resetFileHashes = (): void => {
  memo = null;
  memoRoot = null;
  dirty = false;
};
