/**
 * A minimum-viable headless Chrome driver, spoken over raw CDP.
 *
 * Deliberately not Playwright or Puppeteer. Those bring a ~150MB managed
 * browser download that the forester-ci image does not have and does not want,
 * for a check that is advisory. Everything here rides on dependencies the
 * forest already has (`ws`) plus whatever Chrome the developer already has
 * installed, and degrades to "not available" when there is none.
 *
 * One `ChromeBrowser` owns the process; `newPage()` opens as many independent
 * tabs as the caller wants to drive in parallel.
 */

import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { WebSocket } from "ws";

/** Checked in order; `CHROME_BIN` wins so CI or a nix shell can pin one. */
const CANDIDATES = [
  "google-chrome-stable",
  "google-chrome",
  "chromium",
  "chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
] as const;

/** Chrome writes the port it actually bound here when started with port 0. */
const PORT_FILE = "DevToolsActivePort";
const LAUNCH_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 60_000;
/**
 * Ceiling on waiting for a one-shot CDP event.
 *
 * Unlike a command, an event may simply never arrive — a navigation whose load
 * event fires before the listener attaches, a subresource that stalls, a target
 * that crashes. Without this the await is unbounded and one bad page hangs the
 * whole build with no output, which is exactly what it used to do.
 */
const EVENT_TIMEOUT_MS = 30_000;
/** How long to let Chrome exit gracefully, and to let its writes land after. */
const EXIT_GRACE_MS = 3000;
const EXIT_SETTLE_MS = 150;

export type CdpResult = Record<string, unknown>;

interface Pending {
  readonly resolve: (value: CdpResult) => void;
  readonly reject: (error: Error) => void;
}

interface Waiter {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

/** Resolve a bare command name against PATH, or accept an absolute path. */
function resolveBinary(candidate: string): string | null {
  if (candidate.includes("/")) return fs.existsSync(candidate) ? candidate : null;
  for (const dir of (process.env["PATH"] ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, candidate);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

/** The Chrome this machine has, or null when the check should stand down. */
export function findChrome(): string | null {
  const pinned = process.env["CHROME_BIN"];
  if (pinned) return resolveBinary(pinned);
  for (const candidate of CANDIDATES) {
    const found = resolveBinary(candidate);
    if (found) return found;
  }
  return null;
}

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Poll DevToolsActivePort until Chrome has bound a port, or give up. */
async function awaitDebugPort(userDataDir: string, signal: AbortSignal): Promise<number> {
  const file = path.join(userDataDir, PORT_FILE);
  const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      const first = fs.readFileSync(file, "utf8").split("\n")[0]?.trim();
      const port = Number(first);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // Not written yet — Chrome creates it once the listener is up.
    }
    await sleep(100);
  }
  throw new Error(`chrome did not report a debugging port within ${LAUNCH_TIMEOUT_MS}ms`);
}

/** One CDP connection — a page target, or the browser endpoint itself. */
export class ChromePage {
  readonly #socket: WebSocket;
  readonly #pending = new Map<number, Pending>();
  readonly #waiters = new Map<string, Set<Waiter>>();
  #nextId = 0;
  #closedWith: Error | null = null;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on("message", (raw: Buffer | ArrayBuffer | Buffer[]) => {
      this.#dispatch(
        Buffer.isBuffer(raw) ? raw.toString("utf8") : Buffer.from(raw as ArrayBuffer).toString("utf8"),
      );
    });
    // A socket that drops mid-run must fail every in-flight await rather than
    // leave them pending until their individual timeouts elapse.
    socket.on("close", () => {
      this.#fail(new Error("CDP socket closed"));
    });
    socket.on("error", (error: Error) => {
      this.#fail(error);
    });
  }

  static async connect(endpoint: string): Promise<ChromePage> {
    const socket = new WebSocket(endpoint);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return new ChromePage(socket);
  }

  /** Reject everything outstanding; later calls fail fast with the same cause. */
  #fail(error: Error): void {
    this.#closedWith ??= error;
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
    for (const waiters of this.#waiters.values()) {
      for (const waiter of waiters) waiter.reject(error);
    }
    this.#waiters.clear();
  }

  #dispatch(raw: string): void {
    const message = JSON.parse(raw) as {
      id?: number;
      method?: string;
      result?: CdpResult;
      error?: { message?: string };
    };
    if (typeof message.id === "number") {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message ?? "CDP error"));
      else pending.resolve(message.result ?? {});
      return;
    }
    if (!message.method) return;
    const waiters = this.#waiters.get(message.method);
    if (!waiters) return;
    this.#waiters.delete(message.method);
    for (const waiter of waiters) waiter.resolve();
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<CdpResult> {
    if (this.#closedWith) return Promise.reject(this.#closedWith);
    const id = ++this.#nextId;
    return new Promise<CdpResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${CALL_TIMEOUT_MS}ms`));
      }, CALL_TIMEOUT_MS);
      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /**
   * Resolve the next time `event` fires. Registered *before* the call that
   * triggers it, so the ordering is explicit rather than racy. Rejects once
   * `timeoutMs` elapses — an event that never comes must not stall the caller.
   */
  once(event: string, timeoutMs: number = EVENT_TIMEOUT_MS): Promise<void> {
    if (this.#closedWith) return Promise.reject(this.#closedWith);
    return new Promise<void>((resolve, reject) => {
      const set = this.#waiters.get(event) ?? new Set<Waiter>();
      const waiter: Waiter = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        this.#waiters.get(event)?.delete(waiter);
        reject(new Error(`CDP event ${event} did not fire within ${timeoutMs}ms`));
      }, timeoutMs);
      set.add(waiter);
      this.#waiters.set(event, set);
    });
  }

  close(): void {
    this.#fail(new Error("CDP page closed"));
    this.#socket.close();
  }
}

/** A running headless Chrome, and the tabs opened against it. */
export class ChromeBrowser {
  readonly #process: ChildProcess;
  readonly #browserConn: ChromePage;
  readonly #port: number;
  readonly #userDataDir: string;
  readonly #pages: ChromePage[] = [];

  private constructor(proc: ChildProcess, browserConn: ChromePage, port: number, userDataDir: string) {
    this.#process = proc;
    this.#browserConn = browserConn;
    this.#port = port;
    this.#userDataDir = userDataDir;
  }

  /** Open a fresh tab. Each gets its own CDP socket, so they drive concurrently. */
  async newPage(): Promise<ChromePage> {
    const created = await this.#browserConn.send("Target.createTarget", { url: "about:blank" });
    const targetId = created["targetId"];
    if (typeof targetId !== "string") throw new Error("chrome did not return a target id");
    const page = await ChromePage.connect(`ws://127.0.0.1:${this.#port}/devtools/page/${targetId}`);
    this.#pages.push(page);
    return page;
  }

  /**
   * Chrome keeps flushing its profile after SIGTERM, so removing the directory
   * while it is still exiting races and throws ENOTEMPTY. Wait for the process
   * to actually go, then delete — and treat a leftover temp profile as not
   * worth failing an advisory check over.
   */
  async close(): Promise<void> {
    for (const page of this.#pages) page.close();
    this.#browserConn.close();
    const exited = new Promise<void>((resolve) => {
      this.#process.once("exit", () => {
        resolve();
      });
    });
    this.#process.kill("SIGTERM");
    await Promise.race([exited, sleep(EXIT_GRACE_MS).then(() => this.#process.kill("SIGKILL"))]);
    await sleep(EXIT_SETTLE_MS);
    try {
      await fs.promises.rm(this.#userDataDir, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // A stray profile in the OS temp dir is harmless; the check's result is not.
    }
  }

  /**
   * Launch Chrome and attach to its browser-level endpoint.
   *
   * `--headless=new` is the supported mode in current Chrome; the flags after
   * it exist to make layout deterministic (a fixed scale factor) and to keep
   * the run from touching the developer's real profile.
   */
  static async launch(binary: string, signal: AbortSignal): Promise<ChromeBrowser> {
    const userDataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "forest-mathlint-"));
    const proc = spawn(
      binary,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${userDataDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-extensions",
        "--force-device-scale-factor=1",
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    try {
      const port = await awaitDebugPort(userDataDir, signal);
      // A browser that accepts the connection and never answers must not hang the build.
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]);
      const version = (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: deadline }).then((r) => r.json())) as {
        webSocketDebuggerUrl?: string;
      };
      if (!version.webSocketDebuggerUrl) throw new Error("chrome exposed no browser endpoint");
      const browserConn = await ChromePage.connect(version.webSocketDebuggerUrl);
      return new ChromeBrowser(proc, browserConn, port, userDataDir);
    } catch (error) {
      proc.kill("SIGKILL");
      await fs.promises.rm(userDataDir, { recursive: true, force: true });
      throw error;
    }
  }
}
