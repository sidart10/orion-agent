"use client";

import { useCallback } from "react";
import { buildVisualAnnotationHandoff } from "@/lib/canvas/visual-annotation";
import { useCanvasStore } from "@/stores/canvasStore";
import { usePendingPromptStore } from "@/stores/pendingPromptStore";

export function useVisualAnnotationSubmit(): () => boolean {
  return useCallback(() => {
    const canvasStore = useCanvasStore.getState();
    const visualAnnotation = canvasStore.visualAnnotation;
    const handoff = buildVisualAnnotationHandoff(
      visualAnnotation,
      canvasStore.lastSelection,
    );

    if (!handoff || visualAnnotation.status !== "active") return false;

    usePendingPromptStore.getState().setPending({
      message: handoff.message,
      contentBlocks: handoff.contentBlocks,
      source: "annotation",
      autoSend: visualAnnotation.intent !== "stage",
    });

    canvasStore.clearLastSelection();
    canvasStore.exitVisualAnnotationMode();
    return true;
  }, []);
}
