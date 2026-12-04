/*
 * Dev-only editing of the source behind the page (strict TypeScript).
 *
 * Served bundled at /__dev/source-edit.js by the dev server (server.ts), on
 * localhost (or the LAN in LAN mode) only; never part of the published output.
 *
 * The compiler stamps each rendered element with the bytes of the author's
 * source that produced it (`data-src`, see src/build/source-span.ts). The
 * editors here open a piece of the page, and write the edit back to exactly
 * those bytes through /__dev/source-edit, which refuses if they changed since
 * the page was built:
 *
 *   - source-edit/math.ts: formulas, in MathLive.
 *   - source-edit/quiver.ts: tikz-cd diagrams, in the vendored q.uiver.
 *   - source-edit/texfig.ts: any drawing LaTeX makes, as source beside a recompiled preview.
 *   - source-edit/blocks.ts: moving blocks and list items, through the AST
 *     editor (src/build/prose/).
 *   - source-edit/codeblock.ts: code blocks (\codeblock), in a plain monospace field.
 *   - source-edit/text.ts: a paragraph's text, edited in place.
 *   - source-edit/infrule.ts: inference rules (\\infrule), edited as rules.
 *   - source-edit/insert.ts: adding and deleting blocks, from a palette.
 *   - source-edit/heading.ts: a section's title and taxon, in its heading.
 *   - source-edit/latex-copy.ts: copying a formula or figure as written or as a document.
 *   - source-edit/switch.ts: opening the same place in the AST view, the flow board or the graph, by key.
 *   - source-edit/palette.ts: the page keys above as entries of the command palette.
 *   - source-edit/pane.ts: a page that is a pane of the split view, selecting in step with the other pane.
 *
 * source-edit/core.ts holds what they share. While any editor is open,
 * `window.__sourceEdit.busy()` holds the dev server's reload.
 *
 * Typechecked via src/dev/tsconfig.json.
 */

import { initBlockMover } from "./source-edit/blocks";
import { initCodeEditor } from "./source-edit/codeblock";
import { initGrammarEditor } from "./source-edit/grammar";
import { initHeadingEditor } from "./source-edit/heading";
import { initInfruleEditor } from "./source-edit/infrule";
import { initBlockInsert } from "./source-edit/insert";
import { initJump } from "./source-edit/jump";
import { initPalette } from "./source-edit/palette";
import { initPane } from "./source-edit/pane";
import { initSwitch } from "./source-edit/switch";
import { initGaps } from "./source-edit/gaps";
import { initLatexCopy } from "./source-edit/latex-copy";
import { initLift } from "./source-edit/lift";
import { initMathEditor } from "./source-edit/math";
import { initQuiverEditor } from "./source-edit/quiver";
import { initTexEditor } from "./source-edit/texfig";
import { initTextEditor } from "./source-edit/text";

initTexEditor();
initMathEditor();
initCodeEditor();
initQuiverEditor();
initBlockMover();
initBlockInsert();
initJump();
initSwitch();
initPane();
initGaps();
initLift();
initTextEditor();
initHeadingEditor();
initInfruleEditor();
initGrammarEditor();
initLatexCopy();
void initPalette();
