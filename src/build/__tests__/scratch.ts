/**
 * Throwaway directories for tests, under the repository's gitignored
 * .scratch/. It is created when missing: a fresh clone, or a forest made from
 * the template, has none, and a test that only made its temporary directory
 * passed or failed by whether another test file had made .scratch first.
 */
import { mkdirSync, mkdtempSync } from "node:fs";
import * as path from "node:path";

/** The repository's .scratch/, three folders above this module's (src/build/__tests__). */
const SCRATCH = path.resolve(__dirname, "..", "..", "..", ".scratch");

/** A new empty directory `.scratch/<prefix>XXXXXX`. */
export const scratchDir = (prefix: string): string => {
  mkdirSync(SCRATCH, { recursive: true });
  return mkdtempSync(path.join(SCRATCH, prefix));
};
