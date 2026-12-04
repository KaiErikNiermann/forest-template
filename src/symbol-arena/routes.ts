/**
 * The arena page's routes, mounted by the dev server at /__dev/symbol-arena/
 * (server.ts) and by the standalone server `just symbol-arena` measures with
 * (serve.ts). One handler, so the page the measurements are taken on is the
 * page the dev server shows.
 *
 *   /                 the page shell
 *   /page.js          src/dev/symbol-arena.ts, bundled
 *   /page.css         src/dev/symbol-arena/page.css
 *   /data.json        what `just symbol-arena` generated
 *   /svg/<hash>.svg   the LaTeX drawings
 *   /theme/…          theme/ (style.css and its fonts), for the published look
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as path from "node:path";
import { decodedOrNull } from "../build/decode";
import { arenaPaths } from "./paths";

export const ARENA_PREFIX = "/__dev/symbol-arena";

export interface ArenaRouteOptions {
  readonly root: string;
  /** Whether this request may be served at all (the dev server's peer check). */
  readonly trusted: (req: IncomingMessage) => boolean;
  /** Bundle a browser entry file to a classic script. */
  readonly compile: (entry: string) => Promise<string>;
}

const TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Symbol arena</title>
<link rel="stylesheet" href="theme/style.css">
<link rel="stylesheet" href="page.css">
</head>
<body>
<main>
<h1>Symbol arena</h1>
<div id="arena"></div>
</main>
<script src="page.js"></script>
</body>
</html>
`;

const send = (res: ServerResponse, status: number, type: string, body: string | Buffer): void => {
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
};

/** `file`, or 404 when it is not a readable file: read once, so a file removed meanwhile is a 404, not a throw. */
const sendFile = (res: ServerResponse, file: string): void => {
  let body: Buffer;
  try {
    body = readFileSync(file);
  } catch {
    send(res, 404, "text/plain", "Not found");
    return;
  }
  send(res, 200, TYPES[path.extname(file)] ?? "application/octet-stream", body);
};

/** `rest` under `base`, or null when it would climb out or is not a well-formed URL path. */
export const within = (base: string, rest: string): string | null => {
  // A malformed escape (`%E0%A4%A`) is no file: decoding it used to throw, reject the handler and, unhandled,
  // stop the dev server (any page in the browser could send it as an <img> request).
  const decoded = decodedOrNull(rest);
  if (decoded === null) return null;
  const file = path.resolve(base, `.${path.posix.normalize(`/${decoded}`)}`);
  return file.startsWith(`${base}${path.sep}`) ? file : null;
};

/** Handles a request under ARENA_PREFIX; false when the URL is not the arena's. */
export const handleArena = async (options: ArenaRouteOptions, req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
  const url = (req.url ?? "/").split("?")[0] ?? "/";
  if (url !== ARENA_PREFIX && !url.startsWith(`${ARENA_PREFIX}/`)) return false;
  if (!options.trusted(req)) { send(res, 403, "text/plain", "Forbidden"); return true; }
  const rest = url.slice(ARENA_PREFIX.length);
  const { svgDir, data } = arenaPaths(options.root);
  switch (rest) {
    case "": { res.statusCode = 302; res.setHeader("Location", `${ARENA_PREFIX}/`); res.end(); break;
    }
    case "/": { send(res, 200, "text/html; charset=utf-8", SHELL); break;
    }
    case "/page.css": { sendFile(res, path.join(options.root, "src", "dev", "symbol-arena", "page.css")); break;
    }
    case "/data.json": { sendFile(res, data); break;
    }
    case "/page.js": {
      try {
        send(res, 200, "text/javascript; charset=utf-8", await options.compile(path.join(options.root, "src", "dev", "symbol-arena.ts")));
      } catch (error) {
        send(res, 500, "text/javascript; charset=utf-8", `// ${error instanceof Error ? error.message : String(error)}`);
      }
      break;
    }
    default: {
      const theme = rest.startsWith("/theme/") ? within(path.join(options.root, "theme"), rest.slice("/theme/".length)) : null;
      if (/^\/svg\/[0-9a-f]{16}\.svg$/.test(rest)) sendFile(res, path.join(svgDir, rest.slice("/svg/".length)));
      else if (theme === null) send(res, 404, "text/plain", "Not found");
      else sendFile(res, theme);
    }
  }
  return true;
};
