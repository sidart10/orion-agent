/**
 * Orion visual annotation contract.
 *
 * This is the state and payload shape for explicit visual annotations over
 * rendered canvas surfaces. It intentionally does not replace Tiptap/native text
 * selection; document text selection remains on the legacy SelectionEvent path
 * until document visual annotation is explicitly designed.
 */

import type { CanvasFileState, CanvasMode, TabState } from "@/types/canvas";

export type VisualAnnotationSurfaceKind =
  | "htmlpreview"
  | "image"
  | "video";

export type VisualAnnotationViewportMode =
  | "desktop"
  | "tablet"
  | "mobile"
  | "custom"
  | "unknown";

export type VisualAnnotationIntent = "send" | "stage" | "queue";

export type VisualAnnotationMarkKind =
  | "box"
  | "pen"
  | "note"
  | "selector";

export type VisualAnnotationUnavailableReason = "empty-canvas" | "unsupported-mode";

export interface VisualAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
  unit: "px" | "ratio";
}

export interface VisualAnnotationPoint {
  x: number;
  y: number;
  unit: "px" | "ratio";
}

export interface VisualAnnotationGeometry {
  viewportRect?: VisualAnnotationRect;
  viewportPath?: VisualAnnotationPoint[];
  imageNaturalRect?: VisualAnnotationRect;
  imageNaturalPath?: VisualAnnotationPoint[];
}

export interface VisualAnnotationScreenshot {
  ref?: string;
  dataUrl?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  capturedAt?: string;
  captureStatus?: "captured" | "fallback" | "failed";
  unavailableReason?: string;
}

export interface VisualAnnotationDomTarget {
  selector?: string;
  tagName?: string;
  text?: string;
  attributes?: Record<string, string>;
}

export interface VisualAnnotationSurface {
  kind: VisualAnnotationSurfaceKind;
  tabId: string | null;
  filePath: string | null;
}

export interface VisualAnnotationDraft {
  id: string;
  surface: VisualAnnotationSurface;
  viewportMode: VisualAnnotationViewportMode;
  screenshot?: VisualAnnotationScreenshot;
  markKind: VisualAnnotationMarkKind;
  geometry?: VisualAnnotationGeometry;
  note?: string;
  domTarget?: VisualAnnotationDomTarget;
  intent: VisualAnnotationIntent;
  createdAt: string;
}

export type VisualAnnotationModeState =
  | {
      status: "idle";
      unavailableReason?: VisualAnnotationUnavailableReason;
    }
  | {
      status: "active";
      surface: VisualAnnotationSurface;
      viewportMode: VisualAnnotationViewportMode;
      markKind: VisualAnnotationMarkKind;
      intent: VisualAnnotationIntent;
      screenshot?: VisualAnnotationScreenshot;
      draft: VisualAnnotationDraft | null;
      startedAt: string;
    };

export interface BeginVisualAnnotationInput {
  viewportMode?: VisualAnnotationViewportMode;
  markKind?: VisualAnnotationMarkKind;
  intent?: VisualAnnotationIntent;
  screenshot?: VisualAnnotationScreenshot;
}

export interface VisualAnnotationCanvasContext {
  mode: CanvasMode | null;
  activeFile: CanvasFileState | null;
  activeTabId: string | null;
  openTabs: TabState[];
}

export const EMPTY_VISUAL_ANNOTATION_STATE: VisualAnnotationModeState = {
  status: "idle",
};

export function resolveVisualAnnotationSurface(
  context: VisualAnnotationCanvasContext,
):
  | { surface: VisualAnnotationSurface; unavailableReason?: never }
  | {
      surface?: never;
      unavailableReason: VisualAnnotationUnavailableReason;
    } {
  const activeTab = context.activeTabId
    ? context.openTabs.find((tab) => tab.id === context.activeTabId)
    : undefined;

  if (!context.mode) {
    return { unavailableReason: "empty-canvas" };
  }

  if (context.mode === "htmlpreview") {
    return {
      surface: {
        kind: "htmlpreview",
        tabId: context.activeTabId,
        filePath:
          context.activeFile?.filePath ?? activeTab?.filePath ?? null,
      },
    };
  }

  if (context.mode === "image" || context.mode === "video") {
    return {
      surface: {
        kind: context.mode,
        tabId: context.activeTabId,
        filePath:
          context.activeFile?.filePath ?? activeTab?.filePath ?? null,
      },
    };
  }

  return {
    unavailableReason:
      context.activeFile || activeTab ? "unsupported-mode" : "empty-canvas",
  };
}
