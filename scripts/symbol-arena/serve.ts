/**
 * A small server for the arena page alone, which `run.ts` points a headless
 * browser at: the dev server needs a built forest and a file watcher, the
 * measurements need only the page, its data and the forest's math macros.
 */
import * as esbuild from "esbuild";
import { createServer, type Server } from "node:http";
import * as path from "node:path";
import { forestEditorMacros } from "../build/editor-macros";
import { ARENA_PREFIX, handleArena } from "./routes";

export const compileBrowserEntry = async (entry: string): Promise<string> => {
  const result = await esbuild.build({ entryPoints: [entry], bundle: true, write: false, format: "iife", target: "es2020", logLevel: "silent" });
  return result.outputFiles[0]?.text ?? "";
};

/** Listens on an ephemeral port on 127.0.0.1; resolves to the server and the arena's URL. */
export const serveArena = (root: string): Promise<{ server: Server; url: string }> => new Promise((resolve) => {
  const server = createServer((req, res) => {
    if (req.url === "/__dev/math-macros.json") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(forestEditorMacros(path.join(root, "trees"))));
      return;
    }
    void handleArena({ root, trusted: () => true, compile: compileBrowserEntry }, req, res).then((handled) => {
      if (!handled) { res.statusCode = 404; res.end("Not found"); }
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    resolve({ server, url: `http://127.0.0.1:${port}${ARENA_PREFIX}/` });
  });
});
