# Authoring guide — inventing a design system from words

You are choosing a small set of **core tokens** for a brand described in words,
in OKLch, that the deterministic binder will validate and stage. Quality lives in
this choice + the posture prose. Aim for the distinctiveness of the built-in
directions below — never a generic greyscale or a pastel-gradient wash.

## The tokens you author

Author **only** the canonical names below. Everything else (type scale, radii,
elevation, motion, layout rhythm, the semantic `--success/--warn/--danger`) falls
back to sensible structural defaults — don't invent token names, and don't author
the structural tokens unless the brief truly needs a specific value.

| Token | Role | Author it? |
|---|---|---|
| `--bg` | Page canvas. Rarely pure white. | ✅ core |
| `--surface` | Cards / elevated panels (slightly lifted from `--bg`). | ✅ core |
| `--fg` | Primary ink / text (high contrast vs `--bg`). | ✅ core |
| `--muted` | Secondary text (mid contrast). | ✅ core |
| `--border` | Standard border (low contrast vs `--bg`). | ✅ core |
| `--accent` | The ONE high-signal brand colour (CTAs, links, one focal element). | ✅ core |
| `--font-display` | Headings / display stack. | ✅ core |
| `--font-body` | Body / UI stack. | ✅ core |
| `--font-mono` | Code / IDs / tabular numerics. | optional |
| `--surface-warm`, `--fg-2`, `--meta`, `--accent-on` | Secondary neutrals. | only if the vibe needs a specific value |

The 8 core tokens (`--bg --surface --fg --muted --border --accent --font-display
--font-body`) are what the capture report + swatch preview render. Get those right.

## OKLch rules (use OKLch for every colour)

`oklch(L% C H)` — **L**ightness 0–100% (perceptual), **C**hroma 0–~0.37
(saturation), **H**ue 0–360°. OKLch is mandated because equal L = equal perceived
lightness, which makes a coherent ramp + adequate contrast tractable.

Build one consistent neutral ramp, then place the accent:

1. **Pick light or dark**, then a near-neutral **hue** for the whole neutral ramp
   (a tiny shared chroma 0.002–0.02 at one hue gives "warm paper" or "cool slate"
   instead of dead grey).
2. **Ramp by lightness** (light theme example): `--bg` ≈ 97–99% · `--surface` ≈
   100% (or +1–2% above bg) · `--border` ≈ 88–92% · `--muted` ≈ 46–55% · `--fg` ≈
   18–26%. Dark theme inverts: `--bg` ≈ 12–18% · `--surface` ≈ +3–5% · `--border`
   ≈ 26–32% · `--muted` ≈ 60–70% · `--fg` ≈ 92–97%.
3. **Contrast floor:** `--fg` vs `--bg` must be a large lightness gap (≳ 65 points)
   — readable body text. `--muted` vs `--bg` ≳ 40 points. `--border` is meant to be
   subtle — a small gap is correct.
4. **Accent:** one confident hue with real chroma (≈ 0.10–0.22). It must read
   clearly on `--bg` (enough lightness gap) and is used sparingly — primary action,
   links, one focal element. Don't flood the layout with it.

## Light exemplar (calm, editorial)

```css
:root{
  --bg: oklch(98% 0.004 95);
  --surface: oklch(100% 0.002 95);
  --fg: oklch(22% 0.018 70);
  --muted: oklch(48% 0.012 70);
  --border: oklch(90% 0.006 95);
  --accent: oklch(52% 0.10 28);
  --font-display: 'Iowan Old Style', Georgia, serif;
  --font-body: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
}
```

## Dark exemplar (software-native)

```css
:root{
  --bg: oklch(16% 0.015 260);
  --surface: oklch(20% 0.016 260);
  --fg: oklch(95% 0.01 260);
  --muted: oklch(66% 0.02 260);
  --border: oklch(30% 0.02 260);
  --accent: oklch(62% 0.17 255);
  --font-display: -apple-system, BlinkMacSystemFont, 'SF Pro Display', system-ui, sans-serif;
  --font-body: -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif;
}
```

## Posture (the prose you add to DESIGN.md after staging)

The token table sets colour + type; the **posture rules** set the *feel* — and are
the real reason a design system is more than a palette. After `orion design author`
stages the candidate, Edit the staged `DESIGN.md` to add 3–6 concrete rules that
fit the brief, e.g.:

- Type: "serif display, sans body" / "one sans family, utility over editorial".
- Surfaces: "no shadows — borders + whitespace carry structure" / "subtle elevation
  on interactive cards only".
- Radii: "near-zero, sharp" / "comfortable 12–16px".
- Accent discipline: "one accent, at most twice per view; never a full-page wash".
- Imagery: "one decisive cropped image" / "show the product/data, not stock vibes".

Never contradict the token values. Keep rules concrete and few.

## Quality bar — the 5 built-in directions (style exemplars)

Match this level of distinctiveness. Keep your result visually distinct from
these; don't blend two.

| Direction | Feel |
|---|---|
| Editorial — Monocle / FT | Serif headlines, ink-on-paper neutrals, generous whitespace, one restrained accent. No shadows/rounded cards. |
| Modern minimal — Linear / Vercel | Quiet system fonts, crisp neutrals, a small visible product palette, hairline borders, tabular numerics. |
| Human — Airbnb / Duolingo | Friendly, generous radii, product-led colour, clear hierarchy, subtle elevation on interactive cards. |
| Tech / utility — Datadog / GitHub | Monospace-friendly, dense tables, status pills, tabular numerics. Show the product, not vibes. |
| Brutalist — Are.na / Yale | Loud oversized serif, monospace body, full-strength borders, asymmetric grid, no shadows/radius. |

## What the binder/self-check will catch (so you don't ship it)

- A colour token typed as a non-colour (e.g. `--accent: 0.5rem`) → rejected, falls
  back to a neutral default (you'll see "default" in the capture report — fix it).
- A `var(--x)` reference to a token that isn't in the contract → rejected.
- A missing core token → reported (it falls back to a neutral default).

These guard the contract; they do NOT judge taste. The palette + posture are yours.
