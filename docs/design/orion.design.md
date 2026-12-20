---
version: alpha
name: Orion
description: Orion Agent design tokens. Machine-readable mirror of the CSS custom properties in design-system/styles/globals.css, design-system/styles/themes.css and the @theme block of src/app/globals.css.

colors:
  # Mode-agnostic: defined once in design-system/styles/globals.css :root and
  # not redefined by either theme block in themes.css.
  gold: "#d4af37"
  gold-bright: "#e5c04e"
  gold-accessible: "#b8972f"
  agent-purple: "#8b7ec8"

  # Same oklch value in both theme blocks (themes.css --orion-accent).
  accent: "#dda734"

  # Parchment (light, the default theme). Source values are oklch in
  # themes.css html[data-orion-theme="parchment"]; hex is the sRGB conversion.
  bg: "#fbf8f5"
  bg-secondary: "#f4efeb"
  bg-tertiary: "#eee6e0"
  bg-quaternary: "#e5dcd5"
  surface: "#ffffff"
  fg: "#0b0b0b"
  fg-muted: "#585858"
  success: "#008d59"
  error: "#892028"
  warning: "#d07600"
  info: "#3f82f0"

  # Obsidian (dark). Source values are oklch in themes.css
  # html[data-orion-theme="obsidian"]; hex is the sRGB conversion.
  bg-dark: "#0f0f0f"
  bg-secondary-dark: "#141414"
  bg-tertiary-dark: "#1a1a1a"
  bg-quaternary-dark: "#222222"
  surface-dark: "#181818"
  surface-elevated-dark: "#1e1e1e"
  fg-dark: "#e8e6e3"
  fg-muted-dark: "#a0a0a0"
  success-dark: "#00af67"
  error-dark: "#de3b3d"
  warning-dark: "#edb417"
  info-dark: "#659dfb"

  # --orion-primary is #D4AF37, the same value as --orion-gold.
  primary: "{colors.gold}"

typography:
  # --text-display in the src/app/globals.css @theme block.
  display:
    fontFamily: Inter
    fontSize: 32px
    lineHeight: 1.1
  # --text-orion-* scale in the src/app/globals.css @theme block.
  md:
    fontFamily: Inter
    fontSize: 14px
    lineHeight: 20px
  base-lg:
    fontFamily: Inter
    fontSize: 13.5px
    lineHeight: 1.55
  base:
    fontFamily: Inter
    fontSize: 13px
    lineHeight: 20px
  sm:
    fontFamily: Inter
    fontSize: 12px
    lineHeight: 16px
  xs-lg:
    fontFamily: Inter
    fontSize: 11.5px
    lineHeight: 1.4
  xs:
    fontFamily: Inter
    fontSize: 11px
    lineHeight: 16px
  2xs-lg:
    fontFamily: Inter
    fontSize: 10.5px
    lineHeight: 1.4
  2xs:
    fontFamily: Inter
    fontSize: 10px
    lineHeight: 14px
  kicker:
    fontFamily: Inter
    fontSize: 9.5px
    lineHeight: 1.2
    letterSpacing: 0.16em

rounded:
  # The universal reset in design-system/styles/globals.css sets every
  # border-radius to 0. Each value below is an opt-in carve-out class.
  none: 0px
  "2": 2px
  "3": 3px
  "4": 4px
  "5": 5px
  "6": 6px
  card: 8px
  "10": 10px
  "12": 12px
  pill: 100px

spacing:
  # --space-* in design-system/styles/globals.css :root (4px base unit),
  # exposed as --spacing-space-* in the src/app/globals.css @theme block.
  space-1: 4px
  space-2: 8px
  space-3: 12px
  space-4: 16px
  space-6: 24px
  space-8: 32px
  space-12: 48px
  space-16: 64px
  # Extra steps in the @theme block (--spacing-13 / -18 / -22).
  "13": 52px
  "18": 72px
  "22": 88px
  # Layout dimensions (--orion-* in :root, --spacing-* in @theme).
  header: 80px
  header-compact: 70px
  sidebar: 240px
  sidebar-collapsed: 72px
  sidebar-icon-only: 48px
  rail: 64px
  canvas: 480px
  context: 320px

components:
  # Surfaces: the html element and the Card primitive (src/components/ui/card.tsx).
  page:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
  page-dark:
    backgroundColor: "{colors.bg-dark}"
    textColor: "{colors.fg-dark}"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.none}"
  card-dark:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.fg-dark}"
    rounded: "{rounded.none}"
  card-interactive:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.card}"

  # Neutral fills: bg-orion-bg-secondary / -quaternary / surface-elevated.
  fill-secondary:
    backgroundColor: "{colors.bg-secondary}"
    textColor: "{colors.fg}"
  fill-secondary-dark:
    backgroundColor: "{colors.bg-secondary-dark}"
    textColor: "{colors.fg-dark}"
  fill-quaternary:
    backgroundColor: "{colors.bg-quaternary}"
    textColor: "{colors.fg}"
  fill-quaternary-dark:
    backgroundColor: "{colors.bg-quaternary-dark}"
    textColor: "{colors.fg-dark}"
  fill-elevated-dark:
    backgroundColor: "{colors.surface-elevated-dark}"
    textColor: "{colors.fg-dark}"

  # Button primitive, default variant (src/components/ui/button.tsx).
  button-primary:
    backgroundColor: "{colors.gold}"
    textColor: "#1a1a1a"
    rounded: "{rounded.none}"
    padding: 16px
    height: 36px
  on-gold-bright:
    backgroundColor: "{colors.gold-bright}"
    textColor: "#1a1a1a"
  on-gold-accessible:
    backgroundColor: "{colors.gold-accessible}"
    textColor: "#1a1a1a"
  on-accent:
    backgroundColor: "{colors.accent}"
    textColor: "#1a1a1a"

  # Input primitive (src/components/ui/input.tsx): bg-orion-bg-2 is an alias
  # of --orion-bg-tertiary.
  input-field:
    backgroundColor: "{colors.bg-tertiary}"
    textColor: "{colors.fg}"
    rounded: "{rounded.none}"
    padding: 16px
    height: 44px
  input-field-dark:
    backgroundColor: "{colors.bg-tertiary-dark}"
    textColor: "{colors.fg-dark}"
    rounded: "{rounded.none}"
    padding: 16px
    height: 44px

  # Text primitive, secondary variant (src/components/ui/text.tsx).
  text-secondary:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg-muted}"
  text-secondary-dark:
    backgroundColor: "{colors.bg-dark}"
    textColor: "{colors.fg-muted-dark}"

  # AgentDot primitive (src/components/ui/agent-dot.tsx), default size.
  agent-dot:
    backgroundColor: "{colors.agent-purple}"
    size: 8px

  # Status colors as text on the page background.
  status-success:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.success}"
  status-error:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.error}"
  status-warning:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.warning}"
  status-info:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.info}"
  status-success-dark:
    backgroundColor: "{colors.bg-dark}"
    textColor: "{colors.success-dark}"
  status-error-dark:
    backgroundColor: "{colors.bg-dark}"
    textColor: "{colors.error-dark}"
  status-warning-dark:
    backgroundColor: "{colors.bg-dark}"
    textColor: "{colors.warning-dark}"
  status-info-dark:
    backgroundColor: "{colors.bg-dark}"
    textColor: "{colors.info-dark}"
---

# Orion Design System

## Overview

This file is the machine-readable token contract. It mirrors the CSS custom properties the app ships; it does not define them. When this file and the CSS disagree, the CSS wins and this file is patched. Design law (gold scarcity, Inter only, no italics, the radius asymmetry, the AI-with-you seam) lives in the repo-root `DESIGN.md`.

Where the tokens live:

- `design-system/styles/globals.css` declares the `--orion-*` properties in `:root` (all but `--orion-border-strong`, which only `themes.css` defines), plus `html.dark`, `html.light` and a `prefers-color-scheme: dark` block.
- `design-system/styles/themes.css` redefines the colour tokens per theme under `html[data-orion-theme="parchment"]` and `html[data-orion-theme="obsidian"]`, in oklch.
- `src/app/globals.css` imports both files (in that order, before `tailwindcss`) and maps the properties to Tailwind v4 utilities in its `@theme` block (`--color-orion-*`, `--text-orion-*`, `--spacing-*`, `--radius-*`, `--shadow-*`).

The theme blocks are what render: `<html>` always carries `data-orion-theme`, and the hex values in the `:root`, `html.dark`, `html.light` and `prefers-color-scheme: dark` blocks of `globals.css` only take effect for tokens the theme blocks do not set. The full trace is in [reference/theme-cascade.md](reference/theme-cascade.md).

In the YAML above, an unsuffixed colour is the Parchment (light, default) value and a `-dark` colour is the Obsidian value. Hex values are sRGB conversions of the oklch source, rounded to the nearest 8-bit channel.

## Colors

Mode-agnostic tokens (set once in `:root`, not redefined by either theme):

| Token | Value | Role |
|---|---|---|
| `--orion-gold` / `--orion-primary` | `#D4AF37` | Primary action colour |
| `--orion-gold-bright` | `#e5c04e` | Brighter gold |
| `--orion-gold-accessible` | `#B8972F` | Darker gold for gold-on-light UI |
| `--orion-primary-muted` | `rgba(212, 175, 55, 0.12)` | Gold tint |
| `--orion-primary-light` | `rgba(212, 175, 55, 0.05)` | Fainter gold tint |
| `--orion-agent-identity` / `--orion-agent-purple` | `#8b7ec8` | Agent identity |
| `--orion-agent-red` / `-teal` / `-orange` / `-green` / `-blue` / `-yellow` / `-cyan` / `-magenta` | `#cf6b6b` / `#6ec8c0` / `#d4a574` / `#6ecf8e` / `#5ba3cf` / `#d4c574` / `#6ec8d4` / `#c87ec0` | Per-agent identity colours |

Themed tokens (from `themes.css`; hex converted from oklch):

| Token | Parchment | Obsidian |
|---|---|---|
| `--orion-bg`, `--orion-bg-primary` | `#fbf8f5` | `#0f0f0f` |
| `--orion-bg-secondary` | `#f4efeb` | `#141414` |
| `--orion-bg-tertiary` (alias `--orion-bg-2`) | `#eee6e0` | `#1a1a1a` |
| `--orion-bg-quaternary` | `#e5dcd5` | `#222222` |
| `--orion-bg-elevated` | `#ffffff` | `#1e1e1e` |
| `--orion-bg-raised` | `#ffffff` | `#222222` |
| `--orion-bg-white` | `#ffffff` | `#181818` |
| `--orion-bg-muted` | `#fbf8f6` at 95% | `#141414` at 95% |
| `--orion-surface` | `#ffffff` | `#181818` |
| `--orion-surface-elevated` | `#ffffff` | `#1e1e1e` |
| `--orion-fg`, `--orion-text-primary` | `#0b0b0b` | `#e8e6e3` |
| `--orion-fg-muted` (alias `--orion-fg-2`), `--orion-fg-secondary`, `--orion-text-secondary` | `#585858` | `#a0a0a0` |
| `--orion-fg-subtle` (alias `--orion-fg-3`) | `fg` at 40% | `fg` at 40% |
| `--orion-fg-faint` (alias `--orion-fg-4`) | `fg` at 20% | `fg` at 20% |
| `--orion-text-tertiary`, `--orion-muted` | `#8f8f8f` | `#636363` |
| `--orion-border` | `#e1dddb` | `#f8f8f8` at 7% |
| `--orion-border-strong` | `#a19e9b` | `#f8f8f8` at 16% |
| `--orion-border-muted` / `-subtle` / `-faint` | `#0b0b0b` at 15% / 10% / 5% | `#f8f8f8` at 15% / 10% / 5% |
| `--orion-success` | `#008d59` | `#00af67` |
| `--orion-error` | `#892028` | `#de3b3d` |
| `--orion-warning` | `#d07600` | `#edb417` |
| `--orion-info`, `--orion-blue` | `#3f82f0` | `#659dfb` |
| `--orion-accent` | `#dda734` | `#dda734` |
| `--orion-code-bg` / `-border` / `-fg` | `#23211f` / `#353230` / `#e7e4e1` | `#121212` / `#222222` / `#e1dddb` |
| `--orion-user-bubble` | `#d3ccc7` | `#161312` |
| `--orion-badge-bg` | `#e6e0db` | `#292929` |
| `--orion-scrollbar` | `#c4c4c4` | `#262626` |

The `@theme` block maps each token above except `--orion-scrollbar` to a `--color-orion-*` utility colour of the same name, except that `--color-orion-badge` reads `--orion-badge-bg`. An extra `--color-orion-agent-bubble` reads `--orion-bg`. It also defines a fixed-value `--color-palette-*` set (overlay, surfaces, borders, a `#C8A84E` gold and its tints, foregrounds) that no file under `src/` uses.

Translucent tokens (`fg-subtle`, `fg-faint`, the border family, `bg-muted`) are kept out of the YAML front matter, which holds opaque hex only. The `--orion-fg-2/3/4` and `--orion-bg-2` aliases are declared with `var()` in `globals.css`, so they follow the themed values.

Text on a gold background is `#1A1A1A`: the Button default variant uses `text-[#1A1A1A]` and `::selection` sets `color: #1A1A1A`. The shadcn bridge variable `--primary-foreground` is white (`0 0% 100%`) and no theme block overrides it.

## Typography

Inter is the only family. `src/app/layout.tsx` loads it with `next/font/google`; `--orion-font-sans`, `--orion-font-serif`, `--font-sans` and `--font-serif` all resolve to an Inter stack. The `html` element sets the font and `body` sets `line-height: 1.6`.

The YAML typography roles mirror `--text-display` and the `--text-orion-*` scale. Other text tokens in the `@theme` block of `src/app/globals.css`:

| Token | Size | Line height | Letter spacing |
|---|---|---|---|
| `--text-2xs` | 9px | 1.4 | |
| `--text-xs` | 10px | 1.4 | |
| `--text-page-h1` | 36px | 1.08 | -0.015em |
| `--text-stat-figure` | 20px | 1 | -0.01em |
| `--text-subnav-tab` | 12.5px | 1.4 | |
| `--text-micro` | 8.5px | 1.2 | |
| `--text-pro-badge` | 8px | 1.2 | 0.04em |
| `--text-canvas-h1` / `-h2` / `-h3` | 48px / 28px / 18px | 1.05 / 1.15 / 1.3 | |
| `--text-canvas-body` | 15px | 1.7 | |
| `--text-canvas-caption` | 10px | 1.4 | 0.3em |
| `--text-canvas-overline` | 11px | 1.4 | 0.08em |
| `--text-canvas-small` | 9px | 1.4 | 0.15em |

Base heading rules in `@layer base` set `h1`-`h6` to 96 / 72 / 48 / 36 / 24 / 20px at weight 500. Tailwind utilities override them.

Tracking tokens: `--tracking-widest` 0.1em, `--tracking-luxury` 0.15em, `--orion-tracking-editorial` 0.25em, `--orion-tracking-ultra` 0.4em.

## Layout

Spacing uses a 4px base unit: `--space-1` to `--space-16` (4, 8, 12, 16, 24, 32, 48, 64px), exposed as `--spacing-space-*`. The `@theme` block adds `--spacing-13` (52px), `--spacing-18` (72px), `--spacing-22` (88px) and the canvas widget steps `--spacing-canvas-xs` / `-sm` / `-md` / `-lg` / `-xl` (4 / 8 / 16 / 24 / 32px), `--spacing-canvas-pad` (40px) and `--spacing-canvas-pad-card` (16px).

Layout dimension tokens: header 80px, compact header 70px, sidebar 240px, collapsed sidebar 72px, icon-only sidebar 48px, rail 64px (80px on hover), chat 480px (min 400px), canvas 480px, context 320px, content max width 850px. They are declared as `--orion-*` in `:root` of `design-system/styles/globals.css`; the `@theme` block re-exposes them as `--spacing-*`, `--width-*`, `--height-header*` and `--max-width-content`, and adds `--max-width-content-wide` (1200px).

The sidebar is resizable from `SIDEBAR_WIDTH_MIN` (240) to `SIDEBAR_WIDTH_MAX` (380) in `src/stores/layoutStore.ts`. When the canvas is open, chat and canvas are resizable `Panel`s in `src/components/layout/AppShell.tsx`, each with `defaultSize={50}`.

## Elevation & Depth

Depth comes from tonal layers: `bg` for the page, `bg-secondary` to `bg-quaternary` for fills, `surface` for cards, `surface-elevated` and `bg-elevated` for raised surfaces. In Obsidian, surfaces are lighter than the page.

Shadow tokens:

| Token | Value |
|---|---|
| `--orion-shadow-sm` | `0 1px 2px 0 rgba(0, 0, 0, 0.05)` |
| `--orion-shadow` | `0 1px 3px 0 rgba(0, 0, 0, 0.1)` |
| `--orion-shadow-md` | `0 4px 6px -1px rgba(0, 0, 0, 0.1)` |
| `--orion-shadow-luxury`, `--shadow-luxury` | `0 10px 30px -10px rgba(0, 0, 0, 0.05)` |
| `--orion-shadow-card`, `--shadow-card` | `0 4px 20px -4px rgba(0, 0, 0, 0.08)` |
| `--orion-shadow-focus`, `--shadow-focus-gold` | `0 0 0 2px rgba(212, 175, 55, 0.2)` |
| `--shadow-gold-hover` | `0 4px 12px rgba(212, 175, 55, 0.15)` |

## Shapes

`design-system/styles/globals.css` resets `border-radius` to `0 !important` on `*`, `*::before` and `*::after`, and the `@theme` block sets `--radius` and `--radius-none` through `--radius-3xl` to 0, so stock `rounded-*` utilities render square. Rounding comes only from these carve-outs, each `!important`:

- `[role="listbox"]`, `[role="menu"]`, `[role="tooltip"]`: 8px.
- Classes `rounded-card` (8px), `rounded-pill` (100px), `rounded-dot` (50%), matched as `[class~="..."]` and repeated in `@layer base`.
- Classes `rounded-2`, `rounded-3`, `rounded-4`, `rounded-5`, `rounded-6`, `rounded-10`, `rounded-12` (the number is the radius in px).
- Class `rounded-userbubble`: `12px 12px 2px 12px`.
- `.animate-spin` and `.timeline-dot` (9999px, in `@layer base`), and the `round` utility (9999px) in `src/app/globals.css`. The `sharp` utility forces 0.
- `[data-pptx-slide] *` in `src/app/globals.css` reverts the reset so generated slide shapes keep their own radii.

The YAML `rounded` keys mirror these classes. `rounded-dot` (50%) and `rounded-userbubble` are not representable as a single dimension and are listed here only.

## Components

The YAML `components` entries anchor tokens to the primitives in `src/components/ui/`:

- **Surfaces:** `page` (the `html` element), `card` and `card-interactive` (the Card primitive; only the `interactive` variant carries `rounded-card`), and `fill-*` entries that pair the remaining neutral tokens with their `bg-orion-*` utilities.
- **Actions:** `button-primary` is the Button default variant: `bg-orion-gold`, `text-[#1A1A1A]`, `h-9 px-4 py-2`, no radius, hover `bg-orion-gold/90`. `on-gold-bright`, `on-gold-accessible` and `on-accent` anchor the other gold tokens with dark text.
- **Forms:** `input-field` is the Input primitive: `bg-orion-bg-2`, `h-11 px-4 py-3`, no radius.
- **Text:** the Text primitive maps `secondary` to `text-orion-fg-muted` (`text-secondary` above), `tertiary` to `text-orion-fg-subtle` and `faint` to `text-orion-fg-faint`. `text-tertiary` and `text-faint` use translucent colours and are not in the YAML.
- **Identity and status:** `agent-dot` is the AgentDot primitive (8px default, `rounded-dot`, `#8b7ec8`). `status-*` entries pair each status colour with the page background.

Tinted status backgrounds use Tailwind opacity modifiers on the token utilities. The Card `danger` variant in `src/components/ui/card.tsx`:

```ts
danger: "bg-orion-error/10 border-orion-error text-orion-fg",
```

## Do's and Don'ts

**Do:**
- Use `orion-*` token utilities (`bg-orion-surface`, `text-orion-fg-muted`). `npm run design:primitives-lint` fails on raw Tailwind palette colours, `dark:` variants and undefined `orion-*` tokens in `src/components/ui`, apart from the entries in its `BASELINE` set.
- Use `#1A1A1A` for text on gold.
- Use a carve-out class (`rounded-card`, `rounded-pill`, `rounded-dot`, `rounded-N`) when an element needs rounding.
- Change a token value in the CSS first, then patch this file to match.

**Don't:**
- Don't use `dark:` variants: the theme blocks already switch the themed colour tokens, and the gold and agent tokens are the same in both themes.
- Don't expect stock Tailwind `rounded-*` utilities to round anything.
- Don't add a colour token here that the CSS does not define.
