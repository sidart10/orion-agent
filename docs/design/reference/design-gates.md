> Last verified against code: **2026-11-11**.

# Design gates

This doc lists every automated check that enforces Orion's design rules: what each one scans, what it rejects, where it runs (CI or local only), and how to read and fix a failure. Read it before you change a UI primitive, a token stylesheet, a lint rule or the canvas artifact linter. The rules themselves live in root [DESIGN.md](../../../DESIGN.md). The full CI map (every workflow and job, branch protection, the summary job) is in [ci-pipeline.md](../../development/ci-pipeline.md); this doc covers only the design-related part. The token values are in [orion-design-tokens.md](orion-design-tokens.md), the layer rules in [tailwind-v4-conventions.md](tailwind-v4-conventions.md) and the theme stylesheet order in [theme-cascade.md](theme-cascade.md).

## Inventory

| Gate | Command | Scope | Fails on | Runs in CI |
| --- | --- | --- | --- | --- |
| Brand gate | `node scripts/brand-gate-check/scanner.mjs --path <p> --blocking` | `.ts` and `.tsx` under the path | any finding, warnings included, when `--blocking` is set | Yes: `brand-gate-check.yml`, only on PRs that touch `src/components/ui/**` |
| CSS guard specs | `CI=true npx vitest run --project=unit tests/unit/design-system tests/unit/tokens tests/unit/fonts tests/unit/dark-mode` | `design-system/styles/globals.css`, `src/app/layout.tsx` and other fixed files | a failing assertion | Yes: `unit-tests` job in `test.yml`, minus the quarantined specs |
| Anti-slop linter specs | `npx vitest run --project=unit tests/unit/sidecar/design-systems/lint-artifact.spec.ts tests/unit/sidecar/hooks/lint-html-artifact-hook.spec.ts` | `lint-artifact.mjs` and its hook | a failing assertion | Yes: `unit-tests` job |
| Anti-slop runtime lint | none; runs inside the app | HTML the agent sends to the canvas | never fails; feeds findings back to the agent | Not a CI gate |
| Primitives lint | `npm run design:primitives-lint` | every `.tsx` under `src/components/ui` | any violation not in `BASELINE` | No |
| Token contract lint | `npm run design:lint` | `docs/design/orion.design.md` | the external CLI's lint result | No |
| `design:check` | `npm run design:check` | `design:lint`, then `design:primitives-lint` | either step | No |
| ast-grep rules | `npm run ast-grep:scan` | `tsx` string fragments, rules in `ast-grep/rules` | not set in this repo: the rules are codemods, see [ast-grep rules](#ast-grep-rules) | No |
| Brand gate smoke test | `node scripts/brand-gate-check/test.mjs` | the scanner itself, against its fixtures | a scanner regression | No |

Confirm the CI column with `rg -n "npm run (design:|ast-grep)" .github/workflows`: it prints nothing. The only design-specific workflow is `.github/workflows/brand-gate-check.yml`.

No token or brand gate scans UI code outside `src/components/ui/`. A raw colour, an italic or a `rounded-*` class in `src/components/chat/` or any other folder passes every CI gate. To check such a folder by hand, point the brand scanner at it without `--blocking`.

## Brand gate (CI)

Files: `scripts/brand-gate-check/scanner.mjs` (CLI), `scripts/brand-gate-check/rules.mjs` (the `RULES` array), `scripts/brand-gate-check/README.md` (rule table, flags and known gaps; read it rather than a copy here).

`.github/workflows/brand-gate-check.yml` triggers on `pull_request` with a path filter of `src/components/ui/**`. It installs no dependencies. Two jobs run on `ubuntu-latest` with the Node version from `.nvmrc`:

| Job | Command |
| --- | --- |
| `blocking-button` | `node scripts/brand-gate-check/scanner.mjs --path src/components/ui/button.tsx --blocking` |
| `blocking-sweep-ui` | `node scripts/brand-gate-check/scanner.mjs --path src/components/ui/ --blocking --format=github` |

What the rules reject, in short (the regexes are in `rules.mjs`):

| Rule id | Severity | Rejects |
| --- | --- | --- |
| `raw-tailwind-color` | error | `text-`, `bg-` or `border-` with `gray`, `red`, `blue`, `green`, `amber`, `emerald`, `yellow` or `zinc` and a shade number |
| `dark-variant` | error | `dark:text-`, `dark:bg-`, `dark:border-` |
| `mono-font` | error | `font-mono`, or a `font-family:` of `monospace`, JetBrains, SF Mono or Menlo |
| `italic` | error | the word `italic` anywhere on a line |
| `rounded-without-spin` | warning | `rounded` with any suffix except `-dot`, `-card`, `-pill`; skips lines with `animate-spin` and lines starting with `//`, `*` or `/*` |
| `multi-gold-primary` | warning | two or more solid `bg-orion-gold` (no `/opacity`) or `variant="default"` in one file; reported once at the first match |

`scanner.mjs` exits 1 when `--blocking` is set and the finding list is non-empty, whatever the severity. A warning therefore fails both CI jobs. Without `--blocking` it prints findings and exits 0.

Reading a failure: the `blocking-sweep-ui` job prints GitHub annotations (`::error` for error rules, `::warning` for warning rules, in the form `::<level> file=...,line=...::[rule:severity] message — snippet`), which show inline on the PR diff. A `::warning` annotation still fails the job. The `blocking-button` job prints text lines of the form `file:line [rule:severity] message — snippet`.

Fixing a failure:

1. Reproduce locally with the job's command. Drop `--blocking` to see every finding while you work.
2. Replace the flagged class with an Orion token utility (for example `text-orion-fg-muted` instead of `text-gray-500`). The token names are in [orion-design-tokens.md](orion-design-tokens.md).
3. For `rounded-*`, use a carve-out class from `design-system/styles/globals.css`. Only `rounded-dot`, `rounded-card` and `rounded-pill` pass the scanner; the other carve-outs that DESIGN.md allows are reported as warnings and fail under `--blocking`.
4. For `italic`, remove the word from the line. The rule has no guard, so `not-italic` and the word in a comment or string are rejected too.

## Unit-job CSS guard specs (CI)

These specs read stylesheets and source files as text and assert on them. They run in the `unit-tests` job of `.github/workflows/test.yml`, which sets `CI: true`. With `CI` set, `vitest.config.ts` drops a quarantine list from the `unit` project, and several design specs are on it. Print the quarantined design specs with:

```bash
rg -n "design-system/|design-tokens/|tokens/|dark-mode/|fonts/|scaffold/design" vitest.config.ts
```

| Spec | Guards | CI |
| --- | --- | --- |
| `tests/unit/design-system/css-token-sync.spec.ts` | The four custom-property blocks in `design-system/styles/globals.css`: `html.dark` equals the `@media (prefers-color-scheme: dark) :root` block; `html.light` redeclares every theme-sensitive property of `:root` with the same value; `html.dark` and `html.light` declare nothing the base blocks lack | Yes |
| `tests/unit/design-system/unlayered-selectors.spec.ts` | No bare element selector (`h1`, `button`, `div` and the rest of `AUDITED_ELEMENTS`) outside `@layer base` in `design-system/styles/globals.css` | Yes |
| `tests/unit/design-system/css-layer-components.spec.ts` | Every class in `COMPONENT_CLASSES_REQUIRING_LAYER` sits inside a `@layer` block in `design-system/styles/globals.css`; `.btn-gold-slide`, `.active-nav`, `.animate-status-pulse` and `.thinking-block` sit in `@layer components` specifically; `.active-nav`, `.sidebar-collapsed` and `.canvas-closed` use no `!important` | Yes |
| `tests/unit/design-system/batch-d-rounded-audit.spec.ts` | The `.animate-spin` radius carve-out, and `rounded-*` removal in a fixed list of component files | No (quarantined) |
| `tests/unit/tokens/*.spec.ts` | Token declarations in `design-system/styles/globals.css` (animation, border radius, shadcn overrides, spacing, Tailwind integration, typography) | Yes, except `color-tokens.spec.ts` |
| `tests/unit/fonts/font-configuration.spec.ts` | The Inter-only font setup in `src/app/layout.tsx` | Yes; the other `fonts/` specs are quarantined |
| `tests/unit/dark-mode/layout-dark-mode.spec.ts` | `src/app/layout.tsx` keeps the `color-scheme` meta tag and the `bg-orion-bg`, `text-orion-fg` and `font-sans` body classes | Yes; `dark-mode-tokens.spec.ts` is quarantined |
| `tests/unit/dark-mode/backdrop-dark-mode.spec.tsx` | `src/components/layout/Backdrop` renders `bg-black/50` and no `dark:` variant | Yes |

Reading a failure: the Vitest assertion message names the property, selector or class. Fixing it:

- `css-token-sync`: when you add or change a theme token in one block of `design-system/styles/globals.css`, make the same change in its mirror block (see the block order in [theme-cascade.md](theme-cascade.md)). A token that exists only in `html.dark` or `html.light` fails the orphan check.
- `unlayered-selectors` and `css-layer-components`: move the rule inside `@layer base` (element selectors) or `@layer components` (component classes). Unlayered CSS beats every Tailwind utility, which is the bug these specs prevent; see [tailwind-v4-conventions.md](tailwind-v4-conventions.md).

Run them as CI does: `CI=true npx vitest run --project=unit tests/unit/design-system tests/unit/tokens tests/unit/fonts tests/unit/dark-mode`. Without `CI=true` the quarantined specs also run, and their failures do not reproduce a CI result.

## Anti-slop lint on canvas HTML (runtime)

This gate runs inside the shipped app, not in CI. `prompts/settings.json` registers `src-tauri/sidecar/hooks/lint-html-artifact-hook.mjs` as a `PostToolUse` command hook on matcher `mcp__canvas__canvas`, with a 5-second timeout. `src-tauri/sidecar/engine/pi-hook-adapter.mjs` compares the tool name case-insensitively with each `|`-separated matcher entry; there is no wildcard or prefix match. The hook, wiring and output path are described in [design-systems-architecture.md](../../architecture/design-systems-architecture.md) and [hooks.md](../../architecture/hooks.md).

The hook does nothing unless `tool_input.action` is `html` and `tool_input.html` is a non-empty string. It then calls `lintArtifact` from `src-tauri/sidecar/design-systems/lint-artifact.mjs`. It never blocks the tool and never edits the artifact: bad JSON input or a linter exception produces an empty `{}` reply. It replies only when at least one P0 or P1 finding exists, and then sends every finding (P2 included) as an `<artifact-lint>` block (built by `renderFindingsForAgent`) in `hookSpecificOutput.additionalContext`. The adapter appends it to the tool result as `[Hook feedback: ...]`, in the string content or, when the content is not a string, in `details`. Internal MCP tool results are normalized to an array `content` (`normalizeToolResult` in `src-tauri/sidecar/engine/mcp-bridge.mjs`), so for the canvas tool the feedback takes the `details` branch.

`lintArtifact` strips HTML comments first, then runs regex checks. List the finding ids with `rg -n "id: '" src-tauri/sidecar/design-systems/lint-artifact.mjs`.

| Id | Severity | Flags |
| --- | --- | --- |
| `purple-gradient` | P0 | a `linear-gradient(...)` containing a hex from `PURPLE_HEXES`, or the word `purple` or `violet` |
| `trust-gradient` | P0 | a blue-to-cyan two-stop gradient (`detectBlueCyanTrustGradient`), only if `purple-gradient` did not fire |
| `ai-default-indigo` | P0 | a hex from `AI_DEFAULT_INDIGO` anywhere after global theme token blocks are stripped, only if `purple-gradient` did not fire |
| `emoji-icon` | P0 | an emoji from `SLOP_EMOJI` inside a heading, `button`, `li` or a `span` whose class contains `icon` |
| `left-accent-card` | P0 | a class rule with `border-left: Npx solid ...` followed in the same rule by a `border-radius` starting with 1 to 9 |
| `sans-display` | P0 | a heading rule matched by `DISPLAY_SANS_RE` |
| `invented-metric` | P0 | a phrase matched by `INVENTED_METRIC_PATTERNS` |
| `filler-copy` | P0 | a phrase matched by `FILLER_PATTERNS` (lorem-style text) |
| `scroll-into-view` | P0 | a `.scrollIntoView(` call |
| `slide-theme-missing` | P0 | a deck-shaped artifact where a `<section class="slide">` has no `light`, `dark`, `hero light` or `hero dark` class |
| `all-caps-no-tracking` | P1 | `text-transform: uppercase` without letter-spacing of at least 0.06em, in a `<style>` rule or an inline `style`; `var()` tracking is resolved through global theme tokens |
| `external-image` | P1 | an `<img>` from Unsplash, placehold.co, placekitten, via.placeholder, picsum or loremflickr |
| `raw-hex` | P1 | more than 12 hex colours in the first `<style>` block outside `:root` |
| `accent-overuse` | P1 | more than 6 `var(--accent)` uses outside `<style>` blocks |
| `slide-rhythm` | P1 | three same-theme slides in a row |
| `missing-section-anchor` | P2 | a `<section>` without `data-od-id` or `data-screen-label` |

What a finding does: the `<artifact-lint>` text lists each finding's severity, id, message, `fix` text and snippet, P0 first, and tells the agent to re-emit a corrected artifact. Nothing stops the first artifact from rendering. To confirm the model sees the feedback, inspect the tool result of a canvas `html` call that has a P0 or P1 finding.

Changing a check: edit `lintArtifact`, then add or update a case in `tests/unit/sidecar/design-systems/lint-artifact.spec.ts`. That spec and `tests/unit/sidecar/hooks/lint-html-artifact-hook.spec.ts` run in the CI unit job, so a behaviour change that breaks an existing case fails CI; a new check with no case is not covered. To lower or raise what triggers a reply, change the `actionable` test in the hook, not the severities.

## Local-only scripts

### `design:primitives-lint`

`scripts/design-primitives-lint.mjs` walks every `.tsx` file under `src/components/ui`, subfolders included. It rejects:

1. `raw-tailwind-color`: a colour prefix (`text`, `bg`, `border`, `ring`, `from`, `to`, `via`, `outline`, `divide`, `fill`, `stroke`, `placeholder`, `caret`, `accent`, `shadow`) followed by a Tailwind palette family (`BANNED_FAMILY`, which includes every family the brand gate checks plus `slate`, `neutral`, `stone`, `orange` and the rest) and a shade number.
2. `bare-white-black`: a colour prefix followed by `white` or `black`, for example `bg-white` or `border-black`.
3. `dark-variant`: any `dark:` used as a Tailwind variant prefix. A JS object key such as `dark: ".dark"` does not match.
4. `undefined-orion-token`: a colour-prefixed `orion-<name>` utility whose `<name>` is not declared in `src/app/globals.css` as `--color-orion-<name>`, `--text-orion-<name>`, `--spacing-orion-<name>`, `--radius-orion-<name>` or `--font-orion-<name>`. An `/opacity` suffix is ignored.

Arbitrary values such as `text-[#1A1A1A]` match none of these.

`BASELINE` in the script suppresses known violations, keyed `relPath::type::value`; every match of that type and value in that file is then ignored. Read the set in the script for the current entries. To pay the debt down, fix the file and delete its entry.

Output: a per-file list (`L<line>: <type> → <value>`), a total, and two report files written to `/tmp/primitives-lint-report.json` and `/tmp/primitives-lint-report.md`. Exit code 0 means clean, 1 means at least one unbaselined violation.

Fixing a failure: use the token utility that the `undefined-orion-token` allowlist accepts, or add the missing token to `src/app/globals.css` if it is a real new token. Add a `BASELINE` entry only for a deliberate exception, with a comment naming the reason, as the existing entries do.

The brand gate and this script overlap but differ. The brand gate also rejects mono fonts, italics, `rounded-*` and repeated gold primaries; this script also rejects white and black utilities, every `dark:` variant, more palette families and undefined `orion-*` tokens. Passing one does not mean passing the other.

### `design:lint` and `design:check`

`design:lint` runs `npx -y @google/design.md@0.1.1 lint docs/design/orion.design.md`. `npx -y` fetches the pinned CLI on first use, so it needs network access. It checks only the token contract file, not any React code. `design:spec` runs the same CLI's `spec --rules` command; the rules `design:lint` applies are defined by that external package, not in this repo.

`design:check` is `npm run design:lint && npm run design:primitives-lint`. It stops at the first failing step.

`design:export:dtcg` and `design:export:tailwind` export the token contract with the same CLI. `design:export:v4` runs `scripts/design-md-to-tailwind-v4.mjs`, which converts the CLI's Tailwind v3 export into a Tailwind v4 `@theme` block and writes it to `/tmp/orion-theme-v4.css` (or the path given as the first argument). Its header states that nothing imports the output: the `@theme` block in `src/app/globals.css` is maintained by hand. These export scripts are comparison tools, not gates.

### ast-grep rules

`sgconfig.yml` points ast-grep at `ast-grep/rules`, and `npm run ast-grep:scan` runs `ast-grep scan` with the `@ast-grep/cli` dev dependency. List the rules with `ls ast-grep/rules`. Every rule targets `tsx` string fragments and carries a `fix:` rewrite:

| Rule id | Matches | Rewrite |
| --- | --- | --- |
| `bg-red-to-orion-error` | `bg-red-400`, `-500` or `-600`, optional `/opacity` | `bg-orion-error` plus the opacity suffix |
| `remove-italic-classes` | the `italic` class | removes it |
| `remove-rounded-classes` | `rounded` and `rounded-sm/md/lg/xl/2xl/full/none`, skipping fragments that contain `animate-spin` | removes it |
| `text-blue-to-orion-gold` | `text-blue-400`, `-500` or `-600` | `text-orion-gold`; severity `warning`, and its message asks for `text-orion-info` where the blue meant information |
| `text-gray-to-orion-fg-muted` | `text-gray-300` to `-600` | `text-orion-fg-muted` |

These are codemods for migrating old class strings as much as checks. Review each rewrite before you apply it, especially `text-blue-to-orion-gold`, whose own message calls the mapping ambiguous.

### Storybook (removed)

Storybook, its story tests and the Playwright visual baselines were removed in #651. No gate renders a component in isolation today; for UI changes, screenshot the running app per the implementation gate in DESIGN.md.

## Which gate to run for which change

| You changed | Run before you push |
| --- | --- |
| A file under `src/components/ui/` | The two brand-gate commands from `brand-gate-check.yml`, then `npm run design:primitives-lint` |
| UI code in any other folder | `node scripts/brand-gate-check/scanner.mjs --path <folder>` (no CI gate covers it), and a screenshot of the running app per the implementation gate in DESIGN.md |
| `design-system/styles/globals.css`, `src/app/globals.css` or `src/app/layout.tsx` | `CI=true npx vitest run --project=unit tests/unit/design-system tests/unit/tokens tests/unit/fonts tests/unit/dark-mode`, then `npm run design:primitives-lint` (it reads the `orion-*` token names from `src/app/globals.css`) |
| `docs/design/orion.design.md` | `npm run design:lint` |
| `lint-artifact.mjs` or the lint hook | `npx vitest run --project=unit tests/unit/sidecar/design-systems/lint-artifact.spec.ts tests/unit/sidecar/hooks/lint-html-artifact-hook.spec.ts` |
| `scripts/brand-gate-check/` | `node scripts/brand-gate-check/test.mjs` |

## Changing a gate safely

1. Change a rule and the files it scans in the same PR. A new brand-gate rule that the current `src/components/ui/` violates turns `brand-gate-check.yml` red on the next PR that touches that folder, even if that PR did not cause it.
2. When you edit `scripts/brand-gate-check/rules.mjs`, run `node scripts/brand-gate-check/test.mjs`. No workflow runs it, and the workflow only triggers on `src/components/ui/**`, so a PR that changes only the scanner gets no brand-gate check at all.
3. To make a local gate blocking in CI, add a step to the `unit-tests` job in `.github/workflows/test.yml`, or a job wired into the `summary` job's `needs` and condition (see [ci-pipeline.md](../../development/ci-pipeline.md)).
4. To widen the brand gate beyond the primitives, add the folder to both the `paths` filter and a scanner `--path` in `brand-gate-check.yml`. Run the scanner on that folder without `--blocking` first and clear the findings, or the new job is red from day one.
5. A spec removed from the CI quarantine list in `vitest.config.ts` becomes blocking for the `unit-tests` job. Run it with `CI=true` first.

## Key files

| Path | Owns |
| --- | --- |
| `package.json` | The `design:*` and `ast-grep:scan` scripts |
| `scripts/brand-gate-check/scanner.mjs`, `rules.mjs`, `test.mjs`, `README.md` | Brand-gate scanner, rules, smoke test and rule reference |
| `.github/workflows/brand-gate-check.yml` | The only design-specific CI workflow |
| `.github/workflows/test.yml` | The `unit-tests` job that runs the CSS guard and anti-slop specs |
| `vitest.config.ts` | Project definitions and the CI quarantine list |
| `scripts/design-primitives-lint.mjs` | Primitives lint and its `BASELINE` |
| `scripts/design-md-to-tailwind-v4.mjs` | Tailwind v4 `@theme` export of the token contract |
| `docs/design/orion.design.md` | Token contract read by `design:lint` and the exports |
| `tests/unit/design-system/`, `tests/unit/tokens/`, `tests/unit/fonts/`, `tests/unit/dark-mode/` | CSS, token and layout guard specs |
| `src-tauri/sidecar/design-systems/lint-artifact.mjs` | `lintArtifact` and `renderFindingsForAgent` |
| `src-tauri/sidecar/hooks/lint-html-artifact-hook.mjs` | PostToolUse hook that runs the anti-slop lint |
| `prompts/settings.json` | Hook registration on matcher `mcp__canvas__canvas` |
| `sgconfig.yml`, `ast-grep/rules/` | ast-grep config and rules |

## Related docs

- [DESIGN.md](../../../DESIGN.md): the design rules these gates approximate, and the implementation gate for UI work
- [ci-pipeline.md](../../development/ci-pipeline.md): every workflow and job, and what no workflow runs
- [design-systems-architecture.md](../../architecture/design-systems-architecture.md): the brand layer for generated artifacts and the anti-slop hook
- [hooks.md](../../architecture/hooks.md): how sidecar command hooks are registered and run
- [orion-design-tokens.md](orion-design-tokens.md): the token names to use when a gate rejects a raw class
- [tailwind-v4-conventions.md](tailwind-v4-conventions.md): why unlayered CSS is rejected
- [theme-cascade.md](theme-cascade.md): the stylesheet blocks the sync guard compares
