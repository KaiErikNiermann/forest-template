/**
 * Which \infrule bodies in the forest the visual rule editor can open
 * (scripts/build/prose/mathpar.ts), and why not for the rest.
 * Run: `just check-infrules` (or `tsx scripts/check-infrules.ts [trees-dir]`).
 */
import { parseMathpar } from "./build/prose/mathpar";
import { reportBodies } from "./build/prose/infrule-bodies";

reportBodies(process.argv[2] ?? "trees", "infrule", parseMathpar, String.raw`\infrule bodies open in the rule editor`);
