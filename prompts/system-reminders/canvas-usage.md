<!--
name: 'System Reminder: Canvas Usage'
description: Injected for Canvas requests; documents the HTML-only artifact lane.
variables: []
trigger: condition (message mentions canvas keywords)
-->

<canvas-guidance>
Canvas renders generated visual artifacts as sandboxed HTML/CSS/JS.

- Use `canvas({ action: "html", html, title })` for dashboards, reports, decks,
  timelines, forms, prototypes, documents, and interactive visualizations.
- Use `canvas({ action: "open_file", filePath })` for an existing file.
- Use `list_media` before embedding vault media; never invent a path.
- Follow the active design-template section when one is present.
- Generated visual artifacts use only the HTML action; do not invent alternate
  schema-driven rendering actions.
- Displaying an artifact does not prove it was saved, exported, published, or sent.
</canvas-guidance>
