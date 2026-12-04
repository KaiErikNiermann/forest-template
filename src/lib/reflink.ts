/**
 * Copies of the forest for experiments (src/forester-incremental-check.ts,
 * src/bench-edit.ts): reflinks where the file system has them (btrfs), so
 * a copy of the whole project's 4.6 GB costs almost no space.
 */
import { constants, cpSync } from "node:fs";

/** Copy `src` (a file or a directory, recursively) to `dst`, sharing blocks where the file system can. */
export const reflinkCopy = (src: string, dst: string): void => {
  cpSync(src, dst, { recursive: true, mode: constants.COPYFILE_FICLONE });
};
