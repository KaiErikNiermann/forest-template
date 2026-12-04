/**
 * Which of its own source files the dev server has loaded, and which of those
 * changed since it started.
 *
 * The server imports server.ts and the modules under src/ once, at start. An
 * edit to any of them (a rename or move of a folder, say) leaves the running
 * server on the old code, and what fails then (a 404 on a dev route) does not
 * say so. server.ts watches the files named here and tells the pages, whose
 * build indicator shows a restart notice.
 */

import * as path from "node:path";

/**
 * The project's own files among `loaded` (the keys of `require.cache`): not
 * dependencies, not scratch output. Tests are not loaded by the server, so a
 * test-only edit is never among them; neither are trees or the theme.
 */
export const projectSources = (loaded: Iterable<string>, projectRoot: string): readonly string[] =>
  [...loaded].filter((file) => {
    const rel = path.relative(projectRoot, file);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return false;
    return !rel.split(path.sep).some((part) => part === "node_modules" || part.startsWith("."));
  });

/** The loaded files that changed, in the order first seen. */
export class StaleCode {
  private readonly changedFiles = new Set<string>();

  constructor(private readonly projectRoot: string) {}

  /** Record a change; true when it is the first for that file (the pages need telling). */
  note(file: string): boolean {
    const rel = path.relative(this.projectRoot, file);
    if (this.changedFiles.has(rel)) return false;
    this.changedFiles.add(rel);
    return true;
  }

  /** Project-relative paths of the changed files; empty while the server runs the code on disk. */
  files(): readonly string[] {
    return [...this.changedFiles];
  }
}
