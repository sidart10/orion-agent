# Editorial — Monocle / FT

> Built-in design direction — a no-brand-needed starting point (Open Design "5 schools").
> Pick this when there is no brand to match and you want a distinctive, opinionated look.

Print-magazine feel for explicitly editorial or publishing briefs. Generous whitespace, large serif headlines, a restrained palette of neutral paper + ink + a single brand-justified accent. Not a default for commerce, SaaS, dashboards, or product utilities.

**References:** Monocle · The Financial Times Weekend · NYT Magazine · It's Nice That

Treat this file as authoritative. `tokens.css` is the binding contract — paste its
`:root` block into every artifact before writing layout. Do not invent tokens outside it.

## 1. Palette

| Token | Value |
|---|---|
| `--bg` | `oklch(98% 0.004 95)` |
| `--surface` | `oklch(100% 0.002 95)` |
| `--surface-warm` | `#f1f5f9` |
| `--fg` | `oklch(20% 0.018 70)` |
| `--fg-2` | `#374151` |
| `--muted` | `oklch(48% 0.012 70)` |
| `--meta` | `#9ca3af` |
| `--border` | `oklch(90% 0.006 95)` |
| `--border-soft` | `#e5e7eb` |
| `--accent` | `oklch(52% 0.10 28)` |
| `--accent-on` | `#ffffff` |
| `--accent-hover` | `color-mix(in oklab, var(--accent), black 8%)` |
| `--accent-active` | `color-mix(in oklab, var(--accent), black 14%)` |

Accent `var(--accent)` (`oklch(52% 0.10 28)`) is the single high-signal colour — use it sparingly.

## 2. Typography

- **Display / headings:** `'Iowan Old Style', 'Charter', Georgia, serif`
- **Body / UI:** `-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif`

## 3. Posture (the rules that make this direction itself)

- Serif display, sans body, mono for metadata only.
- No shadows, no rounded cards — borders + whitespace do the work.
- One decisive image, cropped only at the bottom.
- Kicker / eyebrow in mono uppercase; one accent colour, used at most twice. Never create peach/pink/orange-beige page washes unless the brief requires them.
