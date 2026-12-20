> Last verified against code: **2026-11-11**.

# Orion Design Tokens

Which token to use for a color. Values live in `design-system/styles/globals.css` (hex base blocks) and `design-system/styles/themes.css` (OKLch themes); for every token both files declare, the `themes.css` value is the one that renders (see Which Values Render). The `orion-*` Tailwind utilities are the `--color-orion-*` entries in the `@theme` block of `src/app/globals.css`. Tailwind v4 does not warn about an unknown class: a misspelled or nonexistent token renders as nothing. Full value tables: repo-root `DESIGN.md` §3.

## Critical Rule: Never Use Raw Tailwind Colors

All color classes use `orion-*` tokens. Raw Tailwind palette colors (`gray-500`, `red-400`, `blue-600`, `amber-400`, `zinc-800`, `emerald-500`, `green-500`, `yellow-50`, and `white`/`black` as text or background) are forbidden in components (`DESIGN.md` §3.6).

The automated gates cover only `src/components/ui` (see Verification). Components outside that directory still contain raw `text-white` / `bg-white`, for example `src/components/canvas/widgets/ImagePreviewContext.tsx`; new code follows the rule regardless.

### Quick Mapping (Common Mistakes → Correct)

| Raw Tailwind | Orion Token | When |
|-------------|-------------|------|
| `text-gray-400/500/600` | `text-orion-fg-muted` | Secondary text |
| `text-gray-200/300` | `text-orion-fg` | Primary text |
| `bg-gray-100/200` | `bg-orion-bg-tertiary` | Subtle backgrounds |
| `bg-gray-800/900` | `bg-orion-bg-tertiary` | Same (auto-adapts) |
| `border-gray-200/300` | `border-orion-border` | Standard borders |
| `text-red-400/500/600` | `text-orion-error` | Errors, destructive |
| `bg-red-50/100` | `bg-orion-error/10` | Error backgrounds |
| `text-green-500`, `bg-green-500` | `text-orion-success`, `bg-orion-success` | Success states |
| `text-amber-400`, `bg-amber-500` | `text-orion-warning`, `bg-orion-warning` | Warnings |
| `text-blue-400/500/600` | `text-orion-info` | Info (blue). Gold only for the one active/primary element (`DESIGN.md` §3.1, One Gold Rule) |
| `bg-blue-600` (primary action) | `<Button variant="default">` | Gold primary, max one per view |
| gold used as text on cream | `text-orion-gold-accessible` (`#B8972F`) | `DESIGN.md` §3.1, Gold-as-Text Rule (`#B8972F` is 2.64:1 on cream `#FAF8F5`, below WCAG AA; `DESIGN.md` §15 #9) |
| `bg-yellow-50` | `bg-orion-warning/10` | Warning backgrounds |
| `bg-white` | `bg-orion-surface` | Surface/card backgrounds |
| `text-white` on gold bg | `text-[#1A1A1A]` | Text on gold is always `#1A1A1A` (`DESIGN.md` §2, Text on gold) |
| `bg-zinc-800` | `bg-orion-bg-tertiary` | — |
| `bg-emerald-500` | `bg-orion-success` | — |

### Never Use `dark:` Variants

Orion tokens auto-adapt via CSS custom properties. `src/app/globals.css` defines `@custom-variant dark`, but a `dark:text-gray-400` in a component fights the token system.

```tsx
// WRONG
className="text-gray-600 dark:text-gray-400 bg-gray-100 dark:bg-gray-800"

// RIGHT
className="text-orion-fg-muted bg-orion-bg-tertiary"
```

## Which Values Render

`<html>` always carries `data-orion-theme` (`parchment` or `obsidian`), and the `html[data-orion-theme="…"]` blocks in `themes.css` win over the hex blocks in `design-system/styles/globals.css` for every token they set. So the OKLch theme values are what render; the hex values apply only to tokens no theme block sets, such as `--orion-gold*`, `--orion-primary*` and the agent identity colours (`themes.css` does set `--orion-accent`, to `oklch(0.76 0.14 82)`, `DESIGN.md` §15 #6). The load order, specificity and startup sequence are in [theme-cascade.md](theme-cascade.md).

## Token Reference

### Backgrounds (auto-adapt per theme)

Values from `design-system/styles/themes.css`; the hex in brackets is the sRGB conversion of the OKLch value.

| Token | Parchment (light) | Obsidian (dark) | Use |
|-------|-------------------|-----------------|-----|
| `orion-bg` | `oklch(0.98 0.005 60)` [#fbf8f5] | `oklch(0.168 0 0)` [#0f0f0f] | Page background |
| `orion-bg-secondary` | `oklch(0.955 0.008 60)` [#f4efeb] | `oklch(0.191 0 0)` [#141414] | Section backgrounds |
| `orion-bg-tertiary` | `oklch(0.93 0.012 60)` [#eee6e0] | `oklch(0.218 0 0)` [#1a1a1a] | Subtle fills, inputs |
| `orion-surface` | `oklch(1 0 0)` [#ffffff] | `oklch(0.209 0 0)` [#181818] | Cards, elevated panels |

### Text
| Token | Use |
|-------|-----|
| `orion-fg` | Primary text |
| `orion-fg-muted` | Secondary/helper text |
| `orion-fg-subtle` | Very faint text (`fg` at 40% opacity) |
| `orion-fg-faint` | Near-invisible text (`fg` at 20% opacity) |

Spec-name aliases: `orion-fg-2` = muted, `orion-fg-3` = subtle, `orion-fg-4` = faint, `orion-bg-2` = bg-tertiary (defined in `design-system/styles/globals.css`, registered in the `src/app/globals.css` `@theme`). The bare `--bg-0..3` / `--fg-2..4` names are not app tokens — never in `src/`.

### Borders
| Token | Use |
|-------|-----|
| `orion-border` | Standard borders |
| `orion-border-muted` | Subtle dividers (15% opacity) |
| `orion-border-subtle` | Very faint dividers (10%) |
| `orion-border-faint` | 5% |
| `orion-border-strong` | Stronger containment border. Defined only in the two theme blocks of `themes.css`; no hex fallback in `design-system/styles/globals.css`. It renders because the app always sets `data-orion-theme` ([theme-cascade.md](theme-cascade.md), `DESIGN.md` §15 #1) |

### Status/Semantic
| Token | Use |
|-------|-----|
| `orion-success` | Success states (green) |
| `orion-error` | Error/destructive states (red) |
| `orion-warning` | Warning states (amber) |
| `orion-info` | Informational states (blue) |
| `orion-gold` | Primary action, brand, active (gold allowlist only, `DESIGN.md` §3.1) |

### Opacity Pattern for Backgrounds

Status backgrounds use `/{opacity}` with full-strength text:

```tsx
// Background = token at 10-20% opacity
// Text = token at full strength
className="bg-orion-error/10 text-orion-error"       // Error
className="bg-orion-success/20 text-orion-success"    // Success
className="bg-orion-warning/10 text-orion-warning"    // Warning
className="bg-orion-info/20 text-orion-info"          // Info
className="bg-orion-gold/20 text-orion-gold"          // Active / running (gold allowlist only)
```

### Tokens That Do NOT Exist

These class names compile to nothing:
- `orion-surface-hover` — for a hover use `hover:bg-orion-gold/[0.04]` or, on list rows, `hover:bg-orion-bg-tertiary` (`DESIGN.md` §10)
- `font-display` — there is no display font; Orion is Inter-only (`font-serif` also resolves to Inter, `--font-serif` in `src/app/globals.css`). For display sizes use the `text-display` / `text-page-h1` size utilities.

## Verification

- `npm run design:primitives-lint` (`scripts/design-primitives-lint.mjs`) scans `src/components/ui` for raw palette colors, bare `white`/`black`, `dark:` variants and `orion-*` names missing from `@theme`; it exits non-zero on a violation not in its baseline. It is a manual command, not a CI job.
- The `brand-gate-check` workflow (`.github/workflows/brand-gate-check.yml`) runs `scripts/brand-gate-check/scanner.mjs` with the rules in `scripts/brand-gate-check/rules.mjs` on pull requests that touch `src/components/ui/**`.
- No token or brand gate scans component files outside `src/components/ui`. After a color change there, search the file:

```bash
rg -n '\b(text|bg|border|ring|from|to|via|outline|divide|fill|stroke)-(gray|red|blue|green|amber|zinc|emerald|yellow|slate|neutral|stone|orange)-[0-9]+|\b(text|bg|border|ring)-(white|black)\b|\bdark:[a-z\[]' src/components/path/to/file.tsx
```

- Every design gate, with its scope and CI status, is listed in [design-gates.md](design-gates.md).

## Source

- `design-system/styles/globals.css`: hex base values and aliases
- `design-system/styles/themes.css`: parchment and obsidian values
- `src/app/globals.css` `@theme`: utility names

## Related docs

- [DESIGN.md](../../../DESIGN.md): §3 colour system with the full value tables, §15 drift register
- [theme-cascade.md](theme-cascade.md): which token block renders and how the theme reaches `<html>`
- [../orion.design.md](../orion.design.md): machine-readable token contract
- [tailwind-v4-conventions.md](tailwind-v4-conventions.md): `@theme`, layers and v4 class names
- [design-gates.md](design-gates.md): what each token lint and brand gate rejects
- [orion-component-standards.md](orion-component-standards.md): status pill and radius patterns that use these tokens
