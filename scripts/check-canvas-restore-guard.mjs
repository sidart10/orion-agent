#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

const root = process.cwd();

const checks = [
  {
    file: "src/components/canvas/CanvasToolbar.tsx",
    required: [
      "data-testid=\"preview-annotation-tools\"",
      "rounded-pill",
      "label=\"Screenshot\"",
      "label=\"Comment\"",
      "label=\"Mark\"",
      "label=\"Edit\"",
      "label=\"Select\"",
      "label=\"Comments (0)\"",
      "onScreenshot?.()",
      "enterVisualAnnotationMode({ markKind: \"note\", intent: \"stage\" })",
      "enterVisualAnnotationMode({ markKind: \"box\", intent: \"stage\" })",
      "enterVisualAnnotationMode({ markKind: \"pen\", intent: \"stage\" })",
    ],
  },
  {
    file: "src/components/canvas/editors/HtmlPreview.tsx",
    required: [
      "captureVisualAnnotationElementPng",
      "captureHtmlPreviewAnnotationSnapshot",
      "setVisualAnnotationScreenshot",
      "<HtmlPreviewAnnotationLayer surfaceRef={previewSurfaceRef} />",
      "onScreenshot={handlePreviewScreenshot}",
      "screenshotDisabled={",
      "rounded-pill inline-flex h-8",
    ],
  },
  {
    file: "src/components/canvas/annotation/VisualAnnotationShell.tsx",
    required: [
      "data-testid=\"visual-annotation-shell\"",
      "Visual annotation composer",
      "placeholder=\"Add a note for this mark\"",
      "value: \"box\"",
      "value: \"pen\"",
      "value: \"note\"",
      "Stage in chat composer",
      "Queue for chat",
      "Send to chat",
      "data-testid={`annotation-tool-${option.value}`}",
      "`annotation-action-${option.value}`",
      "annotation-submit",
    ],
  },
  {
    file: "src/lib/canvas/html-artifact-template.ts",
    required: [
      "orion:bridge-bootstrap",
      "orion:pick-mode",
      "window.__orionEnablePickMode",
      "window.orion.selection.select(payload)",
      "window.orion.events.on('pick-mode'",
    ],
  },
  {
    file: "src/stores/canvasStore.ts",
    required: [
      "visualAnnotation",
      "setVisualAnnotationScreenshot",
      "enterVisualAnnotationMode",
      "exitVisualAnnotationMode",
      "setVisualAnnotationMarkKind",
      "setVisualAnnotationIntent",
      "getCanvasSnapshot",
    ],
  },
];

const failures = [];

for (const check of checks) {
  const filePath = resolve(root, check.file);
  let source = "";
  try {
    source = readFileSync(filePath, "utf8");
  } catch (error) {
    failures.push(`${check.file}: could not read file (${error.message})`);
    continue;
  }

  for (const needle of check.required) {
    if (!source.includes(needle)) {
      failures.push(`${check.file}: missing ${JSON.stringify(needle)}`);
    }
  }
}

if (failures.length > 0) {
  console.error("Canvas restore guard failed.");
  console.error(
    "This check protects the recovered OpenDesign canvas toolbar, preview bridge, and annotation composer from stale-branch regressions.",
  );
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log(
  `Canvas restore guard passed (${checks.length} files checked from ${relative(process.cwd(), root) || "."}).`,
);
