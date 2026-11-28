/**
 * Entry point for the dev server's AST view (/__dev/ast/?tree=<id>): the
 * rendered tree beside the editor's syntax tree of its source, as an xyflow
 * graph. Bundled on request by scripts/build/prose/bundle-view.ts.
 */
import "@xyflow/svelte/dist/style.css";
import { mount } from "svelte";
import App from "./App.svelte";

const target = document.querySelector("#ast-root");
if (!target) throw new Error("AST view: #ast-root is missing from the page shell");
mount(App, { target });
