/*
 * Dev-only editing of the source behind the page (strict TypeScript).
 *
 * Served bundled at /__dev/source-edit.js by the dev server (server.ts), on
 * localhost (or the LAN in LAN mode) only; never part of the published output.
 *
 * The compiler stamps each rendered element with the bytes of the author's
 * source that produced it (`data-src`, see scripts/build/source-span.ts). The
 * editors here open a piece of the page, and write the edit back to exactly
 * those bytes through /__dev/source-edit, which refuses if they changed since
 * the page was built:
 *
 *   - source-edit/math.ts: formulas, in MathLive.
 *   - source-edit/quiver.ts: tikz-cd diagrams, in the vendored q.uiver.
 *   - source-edit/blocks.ts: moving blocks and list items, through the AST
 *     editor (scripts/build/prose/).
 *   - source-edit/text.ts: a paragraph's text, edited in place.
 *   - source-edit/infrule.ts: inference rules (\\infrule), edited as rules.
 *   - source-edit/insert.ts: adding and deleting blocks, from a palette.
 *   - source-edit/heading.ts: a section's title and taxon, in its heading.
 *
 * source-edit/core.ts holds what they share. While any editor is open,
 * `window.__sourceEdit.busy()` holds the dev server's reload.
 *
 * Typechecked via scripts/dev/tsconfig.json.
 */

import { initBlockMover } from "./source-edit/blocks";
import { initGrammarEditor } from "./source-edit/grammar";
import { initHeadingEditor } from "./source-edit/heading";
import { initInfruleEditor } from "./source-edit/infrule";
import { initBlockInsert } from "./source-edit/insert";
import { initLift } from "./source-edit/lift";
import { initMathEditor } from "./source-edit/math";
import { initQuiverEditor } from "./source-edit/quiver";
import { initTextEditor } from "./source-edit/text";

initMathEditor();
initQuiverEditor();
initBlockMover();
initBlockInsert();
initLift();
initTextEditor();
initHeadingEditor();
initInfruleEditor();
initGrammarEditor();
