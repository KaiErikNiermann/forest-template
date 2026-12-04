/**
 * Pages rendered on worker threads. Rendering is synchronous and CPU bound, so
 * in process the xslt stage rendered one page after another however many it
 * awaited at once: an edit to a tree transcluded by 32 pages (15 MB of XML)
 * rendered them serially in 1.6 s (2026-11-27).
 *
 * The pool starts lazily, so a build that renders one page never starts a
 * worker; each worker loads the renderer once (~140 ms). Rendering is a pure
 * function of the XML and the options, so which worker renders a page does not
 * change what it renders to.
 */
import { Worker } from "node:worker_threads";
import { availableParallelism } from "node:os";
import * as path from "node:path";
import type { FlagField, SigDiagnostic } from "@forester/core";

export interface RenderJob {
  readonly id: number;
  readonly xml: string;
  readonly embedFlags: readonly FlagField[] | undefined;
}

export type RenderReply =
  | { readonly id: number; readonly ok: true; readonly html: string; readonly diagnostics: readonly SigDiagnostic[] }
  | { readonly id: number; readonly ok: false; readonly message: string };

export interface RenderPool {
  readonly render: (xml: string) => Promise<{ readonly html: string; readonly diagnostics: readonly SigDiagnostic[] }>;
  readonly close: () => Promise<void>;
}

/** Sized by memory as much as by cores: a large page's render peaks at a few hundred MB. */
export const poolSize = (): number => Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

export const createRenderPool = (embedFlags: readonly FlagField[] | undefined, size = poolSize()): RenderPool => {
  const waiting = new Map<number, { resolve: (r: { html: string; diagnostics: readonly SigDiagnostic[] }) => void; reject: (e: Error) => void }>();
  const workers: Worker[] = [];
  const load = new Map<Worker, number>();
  let next = 0;
  let failure: Error | null = null;
  const spawn = (): Worker => {
    // The worker is TypeScript too: it inherits this process's --import tsx.
    const worker = new Worker(path.join(__dirname, "worker.ts"));
    worker.on("message", (reply: RenderReply) => {
      load.set(worker, (load.get(worker) ?? 1) - 1);
      const job = waiting.get(reply.id);
      if (job === undefined) return;
      waiting.delete(reply.id);
      if (reply.ok) job.resolve({ html: reply.html, diagnostics: reply.diagnostics });
      else job.reject(new Error(reply.message));
    });
    // A worker that dies fails every page still waiting on the pool, loudly.
    worker.on("error", (error: unknown) => {
      const e = error instanceof Error ? error : new Error(String(error));
      failure = e;
      for (const job of waiting.values()) job.reject(e);
      waiting.clear();
    });
    workers.push(worker);
    load.set(worker, 0);
    return worker;
  };
  const leastLoaded = (): Worker => {
    const [first, ...rest] = workers;
    if (first === undefined || workers.length < size) return spawn();
    return rest.reduce((a, b) => ((load.get(a) ?? 0) <= (load.get(b) ?? 0) ? a : b), first);
  };
  return {
    render: (xml) => new Promise((resolve, reject) => {
      if (failure !== null) { reject(failure); return; }
      next += 1;
      waiting.set(next, { resolve, reject });
      const worker = leastLoaded();
      load.set(worker, (load.get(worker) ?? 0) + 1);
      worker.postMessage({ id: next, xml, embedFlags } satisfies RenderJob);
    }),
    close: async () => { await Promise.all(workers.map((w) => w.terminate())); },
  };
};
