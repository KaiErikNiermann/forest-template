/**
 * Entry point for /notes/flow/, the xyflow board of tree pages. Bundled by the
 * `flow-page` build stage into output/notes/flow/flow.js (+ flow.css from the
 * CSS import).
 */
import "@xyflow/svelte/dist/style.css";
import { mount } from "svelte";
import App from "./App.svelte";

const target = document.querySelector("#flow-root");
if (!target) throw new Error("flow page: #flow-root is missing from the page shell");
mount(App, { target });
