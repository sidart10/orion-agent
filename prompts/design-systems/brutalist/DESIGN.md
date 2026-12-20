# Brutalist / experimental — Are.na / Yale

> Built-in design direction — a no-brand-needed starting point (Open Design "5 schools").
> Pick this when there is no brand to match and you want a distinctive, opinionated look.

Loud type. Visible grid. System sans + a single oversized serif. Deliberate ugliness as confidence. Great for art, indie, agency, and manifesto pages.

**References:** Are.na · Yale Center for British Art · mschf · Read.cv

Treat this file as authoritative. `tokens.css` is the binding contract — paste its
`:root` block into every artifact before writing layout. Do not invent tokens outside it.

## 1. Palette

| Token | Value |
|---|---|
| `--bg` | `oklch(98% 0.004 240)` |
| `--surface` | `oklch(100% 0 0)` |
| `--surface-warm` | `#f1f5f9` |
| `--fg` | `oklch(15% 0.02 100)` |
| `--fg-2` | `#374151` |
| `--muted` | `oklch(40% 0.02 100)` |
| `--meta` | `#9ca3af` |
| `--border` | `oklch(15% 0.02 100)` |
| `--border-soft` | `#e5e7eb` |
| `--accent` | `oklch(60% 0.22 25)` |
| `--accent-on` | `#ffffff` |
| `--accent-hover` | `color-mix(in oklab, var(--accent), black 8%)` |
| `--accent-active` | `color-mix(in oklab, var(--accent), black 14%)` |

Accent `var(--accent)` (`oklch(60% 0.22 25)`) is the single high-signal colour — use it sparingly.

## 2. Typography

- **Display / headings:** `'Times New Roman', 'Iowan Old Style', Georgia, serif`
- **Body / UI:** `ui-monospace, 'IBM Plex Mono', 'JetBrains Mono', Menlo, monospace`

## 3. Posture (the rules that make this direction itself)

- Display = serif at extreme sizes (clamp(80px, 12vw, 200px)).
- Body = monospace — yes, monospace as body, deliberately.
- Borders are full-strength fg (1.5–2px), not muted greys.
- Asymmetric layouts: one column 70%, the other 30%.
- Almost no border-radius (0–2px). No shadows. No gradients.
- Underline links, no hover decoration — let the typography carry it.
