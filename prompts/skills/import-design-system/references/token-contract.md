# Token contract — Orion's canonical `:root` vocabulary

Every Orion design system binds the SAME token names, so artifacts can switch
brands by swapping `tokens.css` alone. The importer maps a brand's own CSS
variables onto these names; this is the reference for understanding the result
and hand-fixing anything that fell back to a default.

## The tokens (grouped, in render order)

| Token | Role | Core? |
|---|---|---|
| `--bg` | Page canvas. Never pure white unless the brand says so. | ✅ |
| `--surface` | Cards / elevated panels. | ✅ |
| `--surface-warm` | Secondary/subtle fill (buttons, prominent surfaces). | |
| `--fg` | Primary ink / text. | ✅ |
| `--fg-2` | Emphasised secondary text, dark links. | |
| `--muted` | Secondary body text. | ✅ |
| `--meta` | Tertiary text, captions, metadata. | |
| `--border` | Standard border. | ✅ |
| `--border-soft` | Section dividers, emphasised containment. | |
| `--accent` | The ONE high-signal brand colour (primary CTAs, links, one focal element). | ✅ |
| `--accent-on` | Foreground colour when `--accent` is the background. | |
| `--accent-hover` / `--accent-active` | Derived hover/active (default = `color-mix` darken of `--accent`). | |
| `--success` / `--warn` / `--danger` | Semantic status colours. | |
| `--font-display` | Headings / display. | ✅ |
| `--font-body` | Body / UI. | ✅ |
| `--font-mono` | Code / IDs / tabular numerics. | |
| `--text-xs` … `--text-4xl` | Type scale. | |
| `--leading-body` / `--leading-tight` / `--tracking-display` | Line-height + display tracking. | |
| `--radius-sm` / `--radius-md` / `--radius-lg` / `--radius-pill` | Corner radii. | |
| `--elev-flat` / `--elev-ring` / `--elev-raised` / `--focus-ring` | Elevation / focus. | |
| `--motion-fast` / `--motion-base` / `--ease-standard` | Motion. | |
| `--section-y-*` / `--container-max` / `--container-gutter-*` | Layout rhythm. | |

**Core** = the brand-defining colour + type tokens. The importer reports core
coverage (e.g. "6/8 brand tokens extracted") and renders the swatch preview from
`--bg --surface --fg --muted --border --accent --font-display --font-body`, so
those eight matter most.

## How the importer maps a brand's tokens

Deterministic, per canonical token:

1. **Exact name** — a source `--accent` binds to canonical `--accent` (high confidence).
2. **Name heuristic (needles)** — e.g. `--accent` matches a source var whose name
   contains `accent`, `primary`, or `brand`; `--fg` matches `foreground` / `text` / `fg`;
   `--bg` matches `background` / `bg`; `--surface` matches `surface` / `card` / `panel`;
   `--danger` matches `danger` / `error` / `destructive`. A value-type validator stops a
   colour role binding to a font (medium confidence).
3. **Fallback** — no match → a neutral default. Core tokens that fall back are
   reported at "default" so you know to set them by hand.

It also normalises shadcn/Tailwind bare HSL triplets (`--primary: 222 47% 11%`
→ `hsl(222 47% 11%)`) and synthesises `--font-body` / `--font-display` from plain
`font-family` rules on `body` / `h1` when a site has no `--font-*` vars.

## Hand-fixing a token

To correct a defaulted or wrong value, `Edit` the one line in `tokens.css` inside
the `:root { … }` block:

```css
  --accent: #c96442;        /* was the neutral default #2563eb */
```

Rules:
- Keep the **name** exactly — cross-brand switching depends on it.
- Use a real CSS colour (`#hex`, `rgb()`, `hsl()`, `oklch()`, `color-mix()`); keep
  any `var(--x)` references pointing at in-contract tokens.
- After editing a colour/font, update the matching row in `DESIGN.md` so the prose
  and the contract agree.
- **Light/dark consistency:** if the brand canvas (`--bg`) is dark, make sure the
  structural fills (`--surface`, `--surface-warm`), ink (`--fg`, `--muted`), and
  borders are a coherent dark ramp — don't leave a light default next to a dark
  brand colour.
