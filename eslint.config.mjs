import js from "@eslint/js";
import tseslint from "typescript-eslint";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default [
  js.configs.recommended,
  // Scope tseslint rules to TypeScript files only — they're TS-semantics
  // rules and mis-fire when applied to pure .mjs / .js sidecar code.
  ...tseslint.configs.recommended.map((cfg) => ({
    ...cfg,
    files: ["**/*.{ts,tsx,mts,cts}"],
  })),
  {
    files: ["**/*.{ts,tsx}"],
    plugins: {
      react,
      "react-hooks": reactHooks,
    },
    languageOptions: {
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    settings: {
      react: {
        version: "detect",
      },
    },
    rules: {
      "react/react-in-jsx-scope": "off",
      "react/prop-types": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
      // Spec 9 Task 13: the Claude Agent SDK is no longer a dependency at all
      // (was NFR-6.1 "wrapper only"). Kept as a fail-fast guard so a
      // reintroduced import is a lint error rather than an install-time
      // surprise — src/ is outside the sidecar-scoped absence verifier
      // (src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs), so this is
      // the only gate covering the frontend tree.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@anthropic-ai/claude-agent-sdk",
                "@anthropic-ai/claude-agent-sdk-*",
                "@arizeai/openinference-instrumentation-claude-agent-sdk",
              ],
              message:
                "The Claude Agent SDK was removed in Spec 9 (Pi-only runtime). Orion runs every model through the Pi runtime — there is no Claude SDK to import.",
            },
          ],
        },
      ],
      // Prevent console.log usage, allow warn/error for critical messages
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  // Sidecar TypeScript declaration files (.d.mts). These are ambient type
  // shims for .mjs modules and routinely use `any`. Not correctness issues —
  // silence the TS-hygiene rules for this batch so the real signal (TDZ /
  // no-undef in executable code) stays visible.
  {
    files: ["src-tauri/sidecar/**/*.d.{mts,cts,ts}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-unsafe-function-type": "off",
      "no-unused-vars": "off",
    },
  },
  // Sidecar (.mjs Node code). Catches the TDZ class of bug (two landed in
  // handler.mjs on 2026-04-23) at commit time instead of at user runtime.
  // See docs/architecture/cron-engine-routing.md for why the sidecar's integrity
  // matters — it's the runtime boundary around Orion's single Pi host.
  {
    files: ["src-tauri/sidecar/**/*.{mjs,js}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // The primary goal: catch `const X` used before its declaration line
      // (temporal dead zone). `variables: true` enforces this for const/let.
      // `functions: false` permits normal hoisted-function call sites.
      "no-use-before-define": [
        "error",
        { variables: true, functions: false, classes: true },
      ],
      // Catches typos and missing imports at lint time.
      "no-undef": "error",
      // Warn-only for unused vars — matches the TS config to avoid churn.
      "no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      // Sidecar uses console extensively for structured logging via log().
      // Not enforcing no-console here; log() is the actual convention.
      "no-console": "off",
      // Turn OFF TypeScript-specific rules that leak in from
      // tseslint.configs.recommended (applied globally above). These rules
      // inspect AST nodes shared with JS, so they mis-fire on pure .mjs
      // sidecar code. The JS-equivalent `no-unused-vars` above is what
      // actually enforces this for the sidecar.
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-function-type": "off",
      "@typescript-eslint/no-require-imports": "off",
      // These base rules are stylistic, not correctness — leave noise out
      // of the first pass. Re-enable later if desired.
      "no-useless-escape": "off",
      "no-empty": "off",
      "no-useless-catch": "off",
    },
  },
  // Dormant-per-WFS-ui-revert-2026-04-23 (hide-not-delete). Runtime-unreachable
  // files that reference pre-Multica task-status values no longer in the
  // 5-status union. `@ts-nocheck` is the pragmatic suppression (errors run the
  // full length of each file), but it needs a narrow ESLint exception here.
  // Remove this override and the files together in Phase 3 cleanup.
  {
    files: [
      "src/components/command-center/KanbanBoard.tsx",
      "src/components/command-center/TaskCard.tsx",
      "src/components/memory/AnswerProse.tsx",
      "src/components/memory/LocalGraph.tsx",
      "src/components/project/CalendarMonthView.tsx",
      "src/components/project/CalendarWeekView.tsx",
      "src/components/project/TaskListView.tsx",
      "src/lib/para/task-filters.ts",
    ],
    rules: {
      "@typescript-eslint/ban-ts-comment": "off",
    },
  },
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "out/**",
      "src-tauri/target/**",
      "src-tauri/sidecar/node_modules/**",
      "tests/**",
      "design-system/**",
      "orion-worker/**",
      "*.config.*",
    ],
  },
];
