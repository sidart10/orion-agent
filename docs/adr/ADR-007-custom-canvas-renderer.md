# ADR-007: Custom Canvas Renderer over tldraw (Superseded)

## Status

Superseded on 2026-07-17 by the sandboxed HTML Canvas artifact runtime (PR #487, commit `a4be77eeb`). Successor: [ADR-010](ADR-010-sandboxed-html-artifact-canvas.md). The custom renderer described below had already been replaced by the json-render library on 2026-02-17 (commit `4dd7d19f1`).

The schema-driven renderer, its component catalog, and its PDF path were removed.
Generated charts, dashboards, reports, decks, forms, and prototypes now use the
unified `canvas` tool with `action: "html"`. Existing files continue through
`open_file`. Historical detail below is retained as the original decision record.

## Date

2026-02-14

## Context

Orion Butler's canvas feature needs to render AI-generated structured UI (widgets, charts, data tables, approval cards) alongside document editors (rich text, code, spreadsheets, YAML, PDF). We evaluated third-party canvas libraries for the widget rendering capability.

## Decision

Build a **custom widget renderer** instead of using a third-party canvas library. The implementation consists of 3 core files totaling 620 LOC:

- `src/components/canvas/widgets/catalog.tsx` (425 LOC) -- 18 components: Text, Card, Button, Image, Video, ImageGrid, Chart (bar/line/pie/area via Recharts), MetricCard, DataTable, ApprovalCard, Timeline, Badge, CodeBlock, Markdown, Row, Column, Grid, Divider, Skeleton
- `src/components/canvas/widgets/WidgetRenderer.tsx` (110 LOC) -- Recursive tree renderer with per-node error boundaries and max depth guard (20 levels)
- `src/components/canvas/editors/WidgetCanvas.tsx` (85 LOC) -- Container with header, close button, and action feedback pipeline back to chat via Tauri IPC

The renderer takes a `WidgetSpec` tree (defined in `src/lib/canvas/widget-schema.ts`, 41 LOC) and recursively maps component type strings to React components via `COMPONENT_CATALOG`. User interactions on widgets (button clicks, approvals) are sent back to the chat as messages.

The broader canvas system (all editors + widgets + lib) totals ~3,928 LOC across 22 files.

## Consequences

### Positive
- Zero licensing cost ($0 vs $6K+/yr for tldraw v4 commercial license)
- Full control over component styling, behavior, and Orion design system integration
- Lightweight: 620 LOC core, no heavy runtime dependencies beyond Recharts
- Streaming-compatible: works with `partial-json` for incremental rendering as tokens arrive

### Negative
- Must build and maintain all widget types ourselves
- No drag-and-drop spatial canvas (widgets render in a linear document flow)
- No built-in collaboration or undo/redo

### Neutral
- Uses `yet-another-react-lightbox` (~5KB) for image zoom in ImageGrid
- Charts powered by Recharts (already a project dependency)

## Alternatives Considered

### tldraw v4
Spatial canvas with drag-and-drop. License changed from MIT to commercial at $6K/year. The cost is unjustifiable for a widget rendering use case that does not need spatial positioning.

### Polotno
Canvas library at $2-4K/year. Additionally requires npm overrides for React 19 compatibility, adding maintenance burden.

### @anthropic-ai/artifact-renderer
Does not exist as a published package. Claude.ai uses sandboxed iframes for artifact rendering, which is not available as a reusable library.

## References

- `src/components/canvas/widgets/catalog.tsx` -- 18-component catalog
- `src/components/canvas/widgets/WidgetRenderer.tsx` -- Recursive renderer
- `src/components/canvas/editors/WidgetCanvas.tsx` -- Canvas container
- `src/lib/canvas/widget-schema.ts` -- WidgetSpec type definition
- `PLAN-canvas-full-roadmap.md` -- Canvas roadmap (removed from the tree; recoverable from git tag `archive/2026-08-19/pre-github-only`)

## Post-decision corrections (verified 2026-11-11)

- The four References files no longer exist. `catalog.tsx`, `WidgetRenderer.tsx` and `widget-schema.ts` were deleted on 2026-02-17 in the json-render migration (commit `4dd7d19f1`); `WidgetCanvas.tsx` was deleted with the HTML cutover (commit `a4be77eeb`). The list is historical.
- "18 components" (Decision, References): the list in the Decision section names 19.
- `partial-json` and `yet-another-react-lightbox` (Consequences): neither is a dependency in `package.json`; `recharts` remains.
- "Claude.ai uses sandboxed iframes ... not available as a reusable library" (Alternatives): the shipped canvas runtime is itself a sandboxed iframe. `src/components/canvas/editors/HtmlPreview.tsx` renders model-written HTML with `sandbox="allow-scripts"`; the unified `canvas` tool in `src-tauri/sidecar/canvas/canvas-tools.mjs` exposes the `html` and `open_file` actions. Mechanics: `docs/design/reference/canvas-widget-rendering.md`.
