# Tech / utility — Datadog / GitHub

> Built-in design direction — a no-brand-needed starting point (Open Design "5 schools").
> Pick this when there is no brand to match and you want a distinctive, opinionated look.

Data-dense, monospace-friendly, grid-led. Built for engineers and operators who want information per square inch, not vibes.

**References:** Datadog · GitHub · Cloudflare dashboard · Sentry

Treat this file as authoritative. `tokens.css` is the binding contract — paste its
`:root` block into every artifact before writing layout. Do not invent tokens outside it.

## 1. Palette

| Token | Value |
|---|---|
| `--bg` | `oklch(98% 0.005 250)` |
| `--surface` | `oklch(100% 0 0)` |
| `--surface-warm` | `#f1f5f9` |
| `--fg` | `oklch(22% 0.02 240)` |
| `--fg-2` | `#374151` |
| `--muted` | `oklch(50% 0.018 240)` |
| `--meta` | `#9ca3af` |
| `--border` | `oklch(90% 0.008 240)` |
| `--border-soft` | `#e5e7eb` |
| `--accent` | `oklch(58% 0.16 145)` |
| `--accent-on` | `#ffffff` |
| `--accent-hover` | `color-mix(in oklab, var(--accent), black 8%)` |
| `--accent-active` | `color-mix(in oklab, var(--accent), black 14%)` |

Accent `var(--accent)` (`oklch(58% 0.16 145)`) is the single high-signal colour — use it sparingly.

## 2. Typography

- **Display / headings:** `-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', system-ui, sans-serif`
- **Body / UI:** `-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', system-ui, sans-serif`
- **Mono / code:** `'JetBrains Mono', 'IBM Plex Mono', ui-monospace, Menlo, monospace`

## 3. Posture (the rules that make this direction itself)

- Sans display + sans body (one family) is fine here — utility trumps editorial.
- Tabular numerics everywhere; mono for code / IDs / hashes.
- Dense tables with hairline borders, no row striping.
- Inline status pills (success / warn / danger) with restrained tinted backgrounds.
- Avoid hero images, oversized headlines, marketing copy — show the product instead.
