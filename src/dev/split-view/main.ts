/**
 * Entry point for the dev server's split view (/__dev/split/?tree=<id>&view=board|graph):
 * a tree's document beside the flow board or the graph. Bundled on request by
 * src/build/prose/bundle-view.ts.
 */
import { mount } from "svelte";
import App from "./App.svelte";

const target = document.querySelector("#split-root");
if (!target) throw new Error("split view: #split-root is missing from the page shell");
mount(App, { target });
