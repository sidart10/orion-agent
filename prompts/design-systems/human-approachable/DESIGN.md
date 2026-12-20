# Human / approachable — Airbnb / Duolingo

> Built-in design direction — a no-brand-needed starting point (Open Design "5 schools").
> Pick this when there is no brand to match and you want a distinctive, opinionated look.

Friendly and tactile without the generic cozy canvas. Clean neutral background, product-led colour, generous radii, clear hierarchy. Good for consumer tools, marketplaces, wellness, education, and indie SaaS when the brand has not supplied a palette.

**References:** Airbnb · Duolingo · Miro · Mercury

Treat this file as authoritative. `tokens.css` is the binding contract — paste its
`:root` block into every artifact before writing layout. Do not invent tokens outside it.

## 1. Palette

| Token | Value |
|---|---|
| `--bg` | `oklch(98% 0.004 240)` |
| `--surface` | `oklch(100% 0 0)` |
| `--surface-warm` | `#f1f5f9` |
| `--fg` | `oklch(20% 0.02 240)` |
| `--fg-2` | `#374151` |
| `--muted` | `oklch(50% 0.018 240)` |
| `--meta` | `#9ca3af` |
| `--border` | `oklch(90% 0.006 240)` |
| `--border-soft` | `#e5e7eb` |
| `--accent` | `oklch(56% 0.12 170)` |
| `--accent-on` | `#ffffff` |
| `--accent-hover` | `color-mix(in oklab, var(--accent), black 8%)` |
| `--accent-active` | `color-mix(in oklab, var(--accent), black 14%)` |

Accent `var(--accent)` (`oklch(56% 0.12 170)`) is the single high-signal colour — use it sparingly.

## 2. Typography

- **Display / headings:** `'Söhne', 'Avenir Next', -apple-system, BlinkMacSystemFont, system-ui, sans-serif`
- **Body / UI:** `-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif`

## 3. Posture (the rules that make this direction itself)

- Sans display with strong weight contrast; system body for readability.
- Comfortable radii (12–18px) paired with crisp grid alignment.
- Primary action colour + a secondary/domain accent + clear status colours.
- Subtle elevation only on interactive cards; tasteful gradients allowed for hero/product moments, never a full-page pastel wash.
- Use real product screenshots, data, or labelled placeholders — not generic pastel gradients.
