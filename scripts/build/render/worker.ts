/*
 * One render worker (pool.ts): renders forester XML pages it is sent, as the
 * xslt stage would in process, and answers with the HTML and the construct
 * signature diagnostics in the order they arose.
 */
import { parentPort } from "node:worker_threads";
import { renderForesterXml } from "./render";
import type { RenderJob, RenderReply } from "./pool";
import type { SigDiagnostic } from "@forester/core";

const port = parentPort;
if (port === null) throw new Error("render/worker.ts runs only as a worker thread");
port.on("message", (job: RenderJob) => {
  const diagnostics: SigDiagnostic[] = [];
  try {
    const html = renderForesterXml(job.xml, {
      ...(job.embedFlags === undefined ? {} : { embedFlags: job.embedFlags }),
      onSigDiagnostic: (d) => { diagnostics.push(d); },
    });
    port.postMessage({ id: job.id, ok: true, html, diagnostics } satisfies RenderReply);
  } catch (error) {
    port.postMessage({ id: job.id, ok: false, message: error instanceof Error ? error.stack ?? error.message : String(error) } satisfies RenderReply);
  }
});
