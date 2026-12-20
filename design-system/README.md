# Orion Design System (code)

This directory holds the two stylesheets that define the token values and global base styles for Orion's own app UI. It contains CSS only: there is no TypeScript entry point, and no path alias resolves to `design-system/`.

Design language, rules and locks live in the repo-root [`DESIGN.md`](../DESIGN.md) (hard locks: §2). If this README and `DESIGN.md` disagree, `DESIGN.md` wins.

Two other trees have similar names and hold different things: `prompts/design-systems/` (vendored brand systems for generated artifacts) and `src-tauri/sidecar/design-systems/` (the tooling that imports and injects them).

## What lives here

| Path | Contents |
| --- | --- |
| `styles/globals.css` | Token declarations in four blocks (`:root`, `@media (prefers-color-scheme: dark) { :root }`, `html.dark`, `html.light`). `:root` declares the colour, agent-identity colour, spacing, layout, breakpoint, radius, duration, easing, typography and shadow tokens plus the shadcn variables; the other three blocks redeclare the tokens that differ between light and dark. The file also holds the 200ms theme transition, the universal `border-radius: 0 !important` reset and its radius carve-outs, the `html` / `body` base rules, heading defaults in `@layer base`, component classes in `@layer components`, `@keyframes`, the `*:focus-visible` rule and print rules. |
| `styles/themes.css` | The `html[data-orion-theme="parchment"]` and `html[data-orion-theme="obsidian"]` blocks. Each sets the `--orion-*` colour tokens in `oklch()` and the shadcn bridge variables `--background`, `--foreground`, `--border`, `--input`, and `--card`, `--popover`, `--secondary`, `--muted` and `--destructive` with their `-foreground` companions. These two blocks hold the only declarations of `--orion-border-strong`. The file loads no fonts and sets no font tokens. |

The radius carve-outs in `styles/globals.css` are unlayered attribute selectors: `[class~="rounded-card"]`, `[class~="rounded-pill"]`, `[class~="rounded-dot"]`, `[class~="rounded-userbubble"]`, the numbered `[class~="rounded-2"]`, `-3`, `-4`, `-5`, `-6`, `-10` and `-12`, and `[role="listbox"]`, `[role="menu"]` and `[role="tooltip"]`.

## How the app loads it

1. `src/app/layout.tsx` imports `./globals.css`.
2. `src/app/globals.css` imports, by relative path and in this order, `../../design-system/styles/globals.css`, `../../design-system/styles/themes.css`, then `tailwindcss`.
3. The `@theme` block in `src/app/globals.css` maps the tokens to Tailwind theme variables, for example `--color-orion-gold: var(--orion-gold)`. Tailwind utilities such as `bg-orion-bg` resolve through that mapping.

`components.json` points shadcn at `src/app/globals.css`.

## Which values render

`<html>` always carries a `data-orion-theme` attribute, so a token declared in both files takes its `themes.css` value. Tokens that `themes.css` does not declare take their `globals.css` value: `--orion-gold*` and `--orion-primary*`, the `--orion-agent-*` colours, the spacing, layout, radius, duration, easing, typography and shadow tokens, and the shadcn variables `--primary`, `--primary-foreground`, `--accent`, `--accent-foreground` and `--ring`. The full trace (import order, specificity, how the attribute is set at startup and on a theme change) is in [`docs/design/reference/theme-cascade.md`](../docs/design/reference/theme-cascade.md).

Layer rules for adding selectors to these files: [`docs/design/reference/tailwind-v4-conventions.md`](../docs/design/reference/tailwind-v4-conventions.md).

## Fonts

Inter is the only UI font; monospace appears only inside rendered code blocks (`DESIGN.md` §2). `src/app/layout.tsx` loads it with `next/font/google` and exposes it as `--font-inter`. `--orion-font-sans` and `--orion-font-serif` in `styles/globals.css` are the same Inter stack.

## Related files

| File | Relation |
| --- | --- |
| [`DESIGN.md`](../DESIGN.md) | Design rules and locks. §14 lists where design code lives; §15 is the known-drift register. |
| [`docs/design/orion.design.md`](../docs/design/orion.design.md) | Machine-readable token contract. `npm run design:lint` lints it; `design:export:dtcg`, `design:export:tailwind` and `design:export:v4` export from it. No script writes into `design-system/styles/`: the stylesheets are edited by hand. |
| `src/lib/motion/tokens.ts` | JavaScript constants (`DURATION`, `EASE`) that restate duration and easing tokens from `styles/globals.css` for `motion/react`. Hand-maintained: a change to one of those tokens needs the same change there. |

## Tests

Specs read the stylesheets as text. List them with `rg -l "design-system/styles" tests`. Which of them run in CI is in [`docs/design/reference/design-gates.md`](../docs/design/reference/design-gates.md). The structural guards are:

- `tests/unit/design-system/css-token-sync.spec.ts`: `html.dark` matches the `@media (prefers-color-scheme: dark)` block, `html.light` redeclares every theme-sensitive `:root` token, and neither declares a custom property missing from the base blocks.
- `tests/unit/design-system/unlayered-selectors.spec.ts`: no audited bare element selector (`h1`, `button`, `a`, `div` and the rest of its `AUDITED_ELEMENTS` set) sits outside `@layer base`. `:root`, `html` and `body` are exempt.
- `tests/unit/design-system/css-layer-components.spec.ts`: the listed component classes sit inside a `@layer` block.
- `tests/unit/scaffold/design-system.spec.ts`: the stylesheets are wired into `src/app/globals.css` and `components.json`. `vitest.config.ts` excludes it when `CI` is set, so it runs only locally.
- `tests/unit/scaffold/project-structure.spec.ts`: the `design-system` directory exists.

## Recovering the removed TypeScript tokens and logos

`index.ts`, `tokens/` and `logos/` are not in the tree. They are in git tag `archive/2026-11-11/pre-docs-purge`:

```bash
git ls-tree -r --name-only archive/2026-11-11/pre-docs-purge design-system
git show archive/2026-11-11/pre-docs-purge:design-system/tokens/index.ts
```

The app icons the build uses are in `src-tauri/icons/`; `npm run icon:gen` regenerates them from `src-tauri/icons/icon.png`.

## Related docs

- [`DESIGN.md`](../DESIGN.md): design rules, locks and the drift register
- [`docs/design/reference/theme-cascade.md`](../docs/design/reference/theme-cascade.md): how these stylesheets combine and which value renders
- [`docs/design/reference/orion-design-tokens.md`](../docs/design/reference/orion-design-tokens.md): which `orion-*` utility to use
- [`docs/design/reference/tailwind-v4-conventions.md`](../docs/design/reference/tailwind-v4-conventions.md): layer rules for new selectors
- [`docs/design/reference/design-gates.md`](../docs/design/reference/design-gates.md): specs and lints that read these files
- [`docs/design/orion.design.md`](../docs/design/orion.design.md): machine-readable token contract
