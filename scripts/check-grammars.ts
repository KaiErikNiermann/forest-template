/**
 * Which \grammar bodies in the forest the visual grammar editor can open
 * (scripts/build/prose/bnf.ts), and why not for the rest.
 * Run: `just check-grammars` (or `tsx scripts/check-grammars.ts [trees-dir]`).
 */
import { parseGrammar } from "./build/prose/bnf";
import { reportBodies } from "./build/prose/infrule-bodies";

reportBodies(process.argv[2] ?? "trees", "grammar", parseGrammar, String.raw`\grammar bodies open in the grammar editor`);
