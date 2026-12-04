// Flat ESLint config — lints the first-party TypeScript we own:
//   src/**            (the Node build pipeline)
//   theme/dev/javascript-source/**  (in-page browser modules)
//   theme/flow/**         (the /notes/flow/ board's entry; its .svelte files go
//                         through svelte-check instead)
//   server.ts             (the dev server)
//   e2e/**                (the browser tests of the dev editors)
// plus the stylesheet sources under theme/css/ (see the CSS block at the end).
// Generated output (output/, build/, theme/forester.js, .tmp), vendored code
// (lean/, highlight/, figures/), and plain JS/config files are NOT linted.
//
// Type-aware rules use `projectService`, which resolves each file to its own
// tsconfig automatically (root → src + server, src/dev → DOM, theme/dev
// → browser), so the Node/DOM split is handled without per-file project lists.
import js from "@eslint/js";
import css from "@eslint/css";
import tseslint from "typescript-eslint";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import security from "eslint-plugin-security";
import globals from "globals";

const OWNED = [
  "src/**/*.ts",
  "theme/dev/javascript-source/**/*.ts",
  "theme/flow/**/*.ts",
  "server.ts",
  "e2e/**/*.ts",
];

export default tseslint.config(
  {
    ignores: [
      "output/**",
      "build/**",
      "node_modules/**",
      "**/.tmp/**",
      "**/.scratch/**", // gitignored scratch space: cloned repos bring their own eslint configs
      ".claude/**", // agent worktrees: whole copies of this repo, linted in their own checkout
      "**/*.d.ts",
      "lean/**",
      "highlight/**",
      "figures/**",
      // config + generated/vendored JS — we only lint our own TS
      "**/*.js",
      "**/*.cjs",
      "**/*.mjs",
    ],
  },
  {
    files: OWNED,
    extends: [
      js.configs.recommended,
      tseslint.configs.recommendedTypeChecked,
      sonarjs.configs.recommended,
      unicorn.configs.recommended,
      security.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // --- noise suppression: rules that are predominantly false positives here ---
      "unicorn/prevent-abbreviations": "off", // flags ctx, args, props, el, fn, db, idx, …
      "unicorn/no-null": "off", // `null` is idiomatic against the DOM / JSON
      "security/detect-object-injection": "off", // fires on every `obj[key]` — pure noise
      "security/detect-non-literal-fs-filename": "off", // this is a build tool; dynamic fs paths are the point
      "unicorn/prefer-global-this": "off", // `window` reads clearer than `globalThis` in browser modules
      "unicorn/prefer-module": "off", // the build pipeline is CommonJS (require / __dirname)
      "unicorn/import-style": "off", // fights legitimate, readable import shapes
      "unicorn/text-encoding-identifier-case": "off", // 'utf-8' is the correct spelling in HTML charset metas
      "unicorn/prefer-query-selector": "off", // getElementById is fine and faster for ids
      "unicorn/no-await-expression-member": "off", // `(await x).y` is fine
      "unicorn/no-array-callback-reference": "off", // false-positives on point-free map/filter callbacks
      "unicorn/no-array-reduce": "off", // reduce is a legitimate tool
      "unicorn/consistent-function-scoping": "off", // closures are intentionally co-located inside init()
      "unicorn/no-process-exit": "off", // a CLI build tool legitimately calls process.exit
      "sonarjs/no-nested-functions": "off", // same closures-in-init organization
      "sonarjs/no-nested-conditional": "off", // the auto-fixable unicorn/no-nested-ternary already covers this
      "sonarjs/prefer-regexp-exec": "off", // String#match is fine for non-global patterns
      "sonarjs/no-nested-template-literals": "off", // nested templates stay readable here
      "sonarjs/no-hardcoded-ip": "off", // 127.0.0.1 is the intended dev-server bind address
      "sonarjs/todo-tag": "off", // TODO comments are allowed
      "unicorn/prefer-at": "off", // .at() returns T|undefined (fights strict TS) and DOM collections lack it
      "unicorn/prefer-string-replace-all": "off", // replaceAll is ES2021; the browser tsconfig targets ES2020
      "unicorn/prefer-top-level-await": "off", // the CLI entry's .then/.catch is explicit and fine
      "unicorn/prefer-code-point": "off", // charCodeAt is intentional for the code-unit hashes
      "unicorn/no-array-sort": "off", // default lexicographic sort is intentional + deterministic for builds
      "sonarjs/no-alphabetical-sort": "off", // charcode order is stable across locales for hashing/paths
      // ReDoS rules: no untrusted-input attack surface (static-site build + localhost dev server) and
      // the flagged patterns are simple/linear on trusted author content — so these are noise here.
      "sonarjs/slow-regex": "off",
      "security/detect-unsafe-regex": "off",
      "sonarjs/cognitive-complexity": ["error", 20], // a touch above default for the pipeline/renderer
      // `_`-prefixed names are intentionally unused
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
      // intentional non-breaking spaces live in output string/template/regex literals
      "no-irregular-whitespace": ["error", { skipStrings: true, skipTemplates: true, skipComments: true, skipRegExps: true }],
    },
  },
  // node:test tracks unawaited `test(...)` calls itself — floating promises there are idiomatic.
  {
    files: ["**/__tests__/**/*.ts", "**/*.test.ts"],
    rules: { "@typescript-eslint/no-floating-promises": "off" },
  },
  // Node globals for the build pipeline + server (but not the browser module below).
  {
    files: ["src/**/*.ts", "server.ts"],
    ignores: ["src/dev/**"],
    languageOptions: { globals: globals.node },
  },
  // The browser tests run in Node and hand functions to the page, so both sets.
  {
    files: ["e2e/**/*.ts"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    // locator.getAttribute is Playwright's API, not the DOM's: the autofix to
    // .dataset breaks it.
    rules: { "unicorn/prefer-dom-node-dataset": "off" },
  },
  // Browser globals for the in-page modules.
  {
    files: ["theme/dev/javascript-source/**/*.ts", "theme/flow/**/*.ts", "src/dev/**/*.ts"],
    languageOptions: { globals: globals.browser },
  },
  // ---------------------------------------------------------------------------
  // The stylesheet sources. `theme/style.css` is the generated bundle and is not
  // linted here; the sources under theme/css/ are. This is the checker that knows
  // Baseline, so it is what stops a single-engine feature becoming load-bearing.
  {
    files: ["theme/css/**/*.css"],
    language: "css/css",
    plugins: { css },
    // css.configs.recommended is a config object, not the string form of
    // `extends` — tseslint.config() only accepts the former.
    extends: [css.configs.recommended],
    rules: {
      "css/use-baseline": [
        "error",
        {
          available: "newly",
          // Each of these is a decision, not a convenience.
          allowProperties: [
            // esbuild emits -webkit-user-select into the bundle from the `target`
            // in stages/bundle-css.ts, so the source is correct unprefixed and a
            // hand-written prefix would only trip stylelint's no-vendor-prefix.
            "user-select",
          ],
          allowMediaConditions: [
            // An opt-out only (chrome/toc-float.css): where it is unknown the
            // query is false and the frosted glass stays on, which is correct.
            "prefers-reduced-transparency",
          ],
          allowSelectors: [
            // ::marker only carries colour here; without it the marker keeps the
            // inherited colour, which is a smaller difference than it sounds.
            "marker",
          ],
          allowPropertyValues: {
            // Localhost-only badge, and `monospace` follows it in the same stack.
            "font-family": ["ui-monospace"],
            // Deprecated, deliberately kept: overflow-wrap: break-word is not an
            // exact swap for long tokens. See the note at the declaration.
            "word-break": ["break-word"],
          },
        },
      ],
      // PC-4 — see the per-file exemptions below, which mirror .stylelintrc.json.
      "css/no-important": "error",
      // PC-8. overflow-inline / overflow-block have no cross-engine support, so
      // the physical pair stays: PC-9 outranks PC-8.
      "css/prefer-logical-properties": ["error", { allowProperties: ["overflow-x", "overflow-y"] }],
      "css/no-invalid-at-rules": "error",
      "css/no-duplicate-imports": "error",
      "css/font-family-fallbacks": "error",
      // Off, with reasons:
      //   use-layers        — layers are assigned on the @import in index.css, which
      //                       this rule cannot see across files. src/check-css-layers.ts
      //                       is the check that actually verifies it.
      //   no-invalid-properties — every var() resolves in another file, so it can
      //                       only report "unknown variable" 200 times.
      //   selector-complexity — the deep chains are load-bearing; a nested tree's
      //                       heading is smaller *because* its selector is longer.
      //                       See the header of features/tree-details.css.
      //   relative-font-units — em is the point for nested trees, which scale with
      //                       their depth.
      "css/use-layers": "off",
      "css/no-invalid-properties": "off",
      "css/selector-complexity": "off",
      "css/relative-font-units": "off",
    },
  },
  // The four files that legitimately carry !important, each explained in its own
  // header: a user's reduced-motion preference has to beat every animation; the
  // three Verso rules fight inline styles written by Verso's own JS; and
  // features/figures.css carries a pre-existing one that is documented at the
  // declaration and needs a visual decision to remove. Same list as
  // .stylelintrc.json's overrides.
  {
    files: [
      "theme/css/base/reduced-motion.css",
      "theme/css/features/verso.css",
      "theme/css/features/figures.css",
    ],
    rules: { "css/no-important": "off" },
  },
);
