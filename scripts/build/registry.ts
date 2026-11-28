import type { Stage } from "./types";
import { bundleCss } from "./stages/bundle-css";
import { bundleJs } from "./stages/bundle-js";
import { d3Figures } from "./stages/d3-figures";
import { extraLanguages } from "./stages/extra-languages";
import { forester } from "./stages/forester";
import { graphData } from "./stages/graph-data";
import { flowPage } from "./stages/flow-page";
import { graphPage } from "./stages/graph-page";
import { graphVendor } from "./stages/graph-vendor";
import { inlineAssets } from "./stages/inline-assets";
import { katexCheck } from "./stages/katex-check";
import { macroCheck } from "./stages/macro-check";
import { mathLayout } from "./stages/math-layout";
import { notationRegistry } from "./stages/notation-registry";
import { inlineVerso } from "./stages/inline-verso";
import { publish } from "./stages/publish";
import { sourceMap } from "./stages/source-map";
import { themeSync } from "./stages/theme-sync";
import { verso } from "./stages/verso";
import { xslt } from "./stages/xslt";

/**
 * The canonical registry. Order doesn't matter — the executor topo-sorts.
 * To add a preprocessor: write a new stages/<name>.ts exporting a Stage value
 * and import it here.
 */
export const stages: readonly Stage[] = [
  verso,
  forester,
  bundleJs,
  bundleCss,
  xslt,
  inlineVerso,
  inlineAssets,
  themeSync,
  publish,
  graphVendor,
  graphData,
  graphPage,
  flowPage,
  d3Figures,
  extraLanguages,
  notationRegistry,
  sourceMap,
  katexCheck,
  macroCheck,
  mathLayout,
] as const;
