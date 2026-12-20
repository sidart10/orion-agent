# Modern minimal — Linear / Vercel

> Built-in design direction — a no-brand-needed starting point (Open Design "5 schools").
> Pick this when there is no brand to match and you want a distinctive, opinionated look.

Quiet, precise, software-native. System fonts, crisp neutral foundations, and a small but visible product palette (primary + secondary + status) so the interface feels shipped rather than greyscale. The chrome stays restrained while interaction states, charts, and product moments carry colour.

**References:** Linear · Vercel · Notion 2024 · Stripe docs

Treat this file as authoritative. `tokens.css` is the binding contract — paste its
`:root` block into every artifact before writing layout. Do not invent tokens outside it.

## 1. Palette

| Token | Value |
|---|---|
| `--bg` | `oklch(99% 0.002 240)` |
| `--surface` | `oklch(100% 0 0)` |
| `--surface-warm` | `#f1f5f9` |
| `--fg` | `oklch(18% 0.012 250)` |
| `--fg-2` | `#374151` |
| `--muted` | `oklch(54% 0.012 250)` |
| `--meta` | `#9ca3af` |
| `--border` | `oklch(92% 0.005 250)` |
| `--border-soft` | `#e5e7eb` |
| `--accent` | `oklch(58% 0.18 255)` |
| `--accent-on` | `#ffffff` |
| `--accent-hover` | `color-mix(in oklab, var(--accent), black 8%)` |
| `--accent-active` | `color-mix(in oklab, var(--accent), black 14%)` |

Accent `var(--accent)` (`oklch(58% 0.18 255)`) is the single high-signal colour — use it sparingly.

## 2. Typography

- **Display / headings:** `-apple-system, BlinkMacSystemFont, 'SF Pro Display', system-ui, sans-serif`
- **Body / UI:** `-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif`

## 3. Posture (the rules that make this direction itself)

- Tight letter-spacing on display sizes (-0.02em).
- Hairline borders only; no shadows except dropdowns/modals.
- Mono numerics with `font-variant-numeric: tabular-nums`.
- Sticky frosted nav; content-led layouts with one product illustration or data visualization when it clarifies the product.
- Controlled colour: primary action + one secondary signal + status colours. Avoid monochrome output, but never flood every card with gradients.
