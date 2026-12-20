---
name: canvas-patterns
description: "Build polished visual artifacts in Orion's sandboxed HTML Canvas. Auto-invoked for Canvas requests."
user-invocable: false
version: "3.0"
---

# HTML Canvas Patterns

Orion has one generated-artifact lane: `canvas({ action: "html", html, title })`.
Use it for dashboards, reports, decks, timelines, forms, prototypes, editorial
documents, data visualizations, and interactive experiences. Existing files use
`canvas({ action: "open_file", filePath })`.

## Output contract

- Return semantic, accessible HTML with responsive CSS.
- A fragment is sufficient; Canvas supplies the document shell and runtime.
- Inline CSS and JavaScript are supported. Do not depend on a schema-driven
  component renderer or emit JSON UI specifications.
- Use the active design template and design system when they are injected.
- Keep claims, dates, metrics, and source labels traceable to supplied evidence.
- For slides, build a real HTML deck with one clearly bounded slide per section,
  keyboard navigation, and print-friendly dimensions.

## Available HTML runtime

Canvas preloads React, ReactDOM, Babel, Tailwind, Lucide, and Recharts. Sucrase is
available for `text/typescript` and `text/tsx` blocks. Do not add duplicate CDN
imports for those libraries.

Use Orion design tokens (`bg-orion-bg`, `text-orion-fg`, `bg-orion-surface`,
`text-orion-fg-muted`, `bg-orion-gold`) instead of arbitrary palette colors.
Gold is an accent, not a background for large regions.

## Composition

- Start with a clear title and purpose.
- Use generous spacing and a visible hierarchy.
- Prefer flat sections and dividers over nested card grids.
- Make tables readable, charts labelled, and controls keyboard accessible.
- Use interaction only when it helps the task.
- Make desktop artifacts responsive down to a narrow Canvas panel.

## Media

Never guess vault paths. Call `list_media` first, then use the returned `assetUrl`
verbatim in `<img>`, `<video>`, or `<audio>` elements. If nothing relevant exists,
ask the user or generate the asset first.

## Bridge

For host capabilities inside an HTML artifact, follow the `canvas-bridge` skill.
All writes remain user-reviewed; never imply that displaying an artifact saved,
published, exported, or sent it.
