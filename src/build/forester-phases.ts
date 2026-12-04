/**
 * Forester's own phase timings (FORESTER_PHASES=1, the compiler's
 * Phase_timer): one JSON line on stderr per phase, {"forester_phase":NAME,
 * "ms":MS}, and per external program its LaTeX jobs ran,
 * {"forester_tool":NAME,"ms":MS,"count":N}, summed over jobs that run in
 * parallel. Read as parts inside the stage's `forester build` call.
 */
import type { StagePart } from "./build-run";

/** The part a line of forester's stderr reports, inside `within`; null for any other line. */
export const foresterPart = (line: string, within: string): StagePart | null => {
  if (!line.startsWith("{\"forester_")) return null;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const ms = v["ms"];
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  const durationMs = Math.round(ms);
  if (typeof v["forester_phase"] === "string") return { label: v["forester_phase"], kind: "phase", durationMs, within };
  const count = v["count"];
  if (typeof v["forester_tool"] === "string" && typeof count === "number") {
    return { label: `${v["forester_tool"]} ×${count}`, kind: "tool", durationMs, within };
  }
  return null;
};
