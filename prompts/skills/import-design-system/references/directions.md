# Built-in directions (the no-brand path)

When the user has no brand to match, they don't need an import — Orion ships 5
distinctive, opinionated **directions** as bundled design systems. They appear in
Settings → Design Systems like any other brand. Present these, let the user pick,
and point them at the picker to select it. No files to write.

Keep them visually distinct — that's the point; don't blend two.

| Slug | Name | When to suggest | Feel |
|---|---|---|---|
| `editorial-monocle` | Editorial — Monocle / FT | Publishing, essays, long-form, magazine briefs | Serif headlines, ink-on-paper neutrals, generous whitespace, one restrained accent. **Not** for SaaS/dashboards. |
| `modern-minimal` | Modern minimal — Linear / Vercel | Software products, SaaS, docs, changelogs | Quiet system fonts, crisp neutrals, a small visible product palette, hairline borders. |
| `human-approachable` | Human — Airbnb / Duolingo | Consumer tools, marketplaces, wellness, education, indie SaaS | Friendly, generous radii, product-led colour, clear hierarchy. |
| `tech-utility` | Tech / utility — Datadog / GitHub | Dashboards, dev tools, data-dense ops surfaces | Monospace-friendly, tabular numerics, dense tables, status pills. Show the product, not vibes. |
| `brutalist` | Brutalist — Are.na / Yale | Art, agency, indie, manifesto pages | Loud oversized serif, monospace body, full-strength borders, asymmetric grid, no shadows/radius. |

## How to use

1. Ask the user which fits (or recommend one from the brief: editorial for
   publishing, modern-minimal for SaaS, tech-utility for dashboards, etc.).
2. Tell them: **Settings → Design Systems → select `<slug>`** to make it the house
   style, or scope it to one project via the project's Settings → Defaults.
3. Generate a sample artifact so they can see it, then refine.

If the user later gets a real brand, run the import flow (`§2` of the skill) and
switch the active system to the imported brand.
