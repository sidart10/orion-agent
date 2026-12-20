/**
 * Canvas Store — per-run-canvas seam (Track C4, 2026-06-01).
 *
 * Covers `pinRunToNewCanvas(runId)` + the `pinnedRunId` field on a
 * `background-tasks` tool-panel TabState: pinning a run creates a NEW numbered
 * canvas, opens the background-tasks panel in it seeded with the run, and keeps
 * the denormalized mirror in lockstep with the active canvas instance.
 *
 * Verifies VAL-C4-1 (the per-run-canvas seam).
 */

import { describe, test, expect, beforeEach } from "vitest";
import { useCanvasStore } from "@/stores/canvasStore";

function resetStore() {
  useCanvasStore.getState().reset();
}

/** The 13 active-tab-scoped mirror fields (mirror-invariant check). */
const MIRROR_KEYS = [
  "openTabs",
  "activeTabId",
  "mode",
  "activeFile",
  "isDirty",
  "lastSaved",
  "editorContent",
  "pendingSetContent",
  "workbookData",
] as const;

function assertMirrorInvariant() {
  const state = useCanvasStore.getState();
  if (state.canvases.length === 0) {
    expect(state.openTabs).toEqual([]);
    expect(state.activeTabId).toBeNull();
    return;
  }
  const active = state.canvases.find((c) => c.id === state.activeCanvasId);
  expect(active).toBeDefined();
  for (const k of MIRROR_KEYS) {
    expect((state as unknown as Record<string, unknown>)[k]).toBe(
      (active as unknown as Record<string, unknown>)[k],
    );
  }
}

describe("canvasStore per-run-canvas seam (Track C4)", () => {
  beforeEach(resetStore);

  test("C4-UNIT-001: openToolPanel carries pinnedRunId onto the new tab", () => {
    useCanvasStore
      .getState()
      .openToolPanel("background-tasks", { pinnedRunId: "run-123" });
    const tab = useCanvasStore.getState().openTabs[0];
    expect(tab.kind).toBe("tool-panel");
    expect(tab.toolPanelType).toBe("background-tasks");
    expect(tab.pinnedRunId).toBe("run-123");
    assertMirrorInvariant();
  });

  test("C4-UNIT-002: an un-pinned background-tasks panel has no pinnedRunId", () => {
    useCanvasStore.getState().openToolPanel("background-tasks");
    const tab = useCanvasStore.getState().openTabs[0];
    expect(tab.toolPanelType).toBe("background-tasks");
    expect(tab.pinnedRunId).toBeUndefined();
  });

  test("C4-UNIT-003: pinRunToNewCanvas creates a NEW canvas seeded with the run", () => {
    // Start with a canvas holding an artifact tab.
    useCanvasStore.getState().openFile("/path/a.md", "document");
    const firstCanvasId = useCanvasStore.getState().activeCanvasId!;
    expect(useCanvasStore.getState().canvases).toHaveLength(1);

    const newCanvasId = useCanvasStore
      .getState()
      .pinRunToNewCanvas("run-abc");

    const state = useCanvasStore.getState();
    // A brand-new numbered canvas is now active.
    expect(newCanvasId).not.toBe(firstCanvasId);
    expect(state.activeCanvasId).toBe(newCanvasId);
    expect(state.canvases).toHaveLength(2);

    // The new canvas holds exactly the pinned background-tasks panel.
    expect(state.openTabs).toHaveLength(1);
    const tab = state.openTabs[0];
    expect(tab.toolPanelType).toBe("background-tasks");
    expect(tab.pinnedRunId).toBe("run-abc");
    expect(state.activeTabId).toBe(tab.id);
    expect(state.isCanvasOpen).toBe(true);
    assertMirrorInvariant();
  });

  test("C4-UNIT-004: the original canvas's tabs are isolated from the pinned canvas", () => {
    useCanvasStore.getState().openFile("/path/a.md", "document");
    const firstCanvasId = useCanvasStore.getState().activeCanvasId!;

    useCanvasStore.getState().pinRunToNewCanvas("run-xyz");

    // Switch back to the original canvas — only the artifact tab, no panel.
    useCanvasStore.getState().switchCanvas(firstCanvasId);
    const original = useCanvasStore.getState();
    expect(original.openTabs).toHaveLength(1);
    expect(original.openTabs[0].kind).not.toBe("tool-panel");
    assertMirrorInvariant();
  });

  test("C4-UNIT-005: re-opening the panel with a new pinnedRunId re-seeds the existing tab", () => {
    useCanvasStore
      .getState()
      .openToolPanel("background-tasks", { pinnedRunId: "run-1" });
    expect(useCanvasStore.getState().openTabs).toHaveLength(1);

    // Re-open the same panel type pinned to a DIFFERENT run — dedups (no new
    // tab) but updates the pin.
    useCanvasStore
      .getState()
      .openToolPanel("background-tasks", { pinnedRunId: "run-2" });
    const tabs = useCanvasStore.getState().openTabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].pinnedRunId).toBe("run-2");
    assertMirrorInvariant();
  });

  test("C4-UNIT-006: removing the pinned canvas cleans up (R5 — no leak)", () => {
    useCanvasStore.getState().openFile("/path/a.md", "document");
    const firstCanvasId = useCanvasStore.getState().activeCanvasId!;
    const pinnedCanvasId = useCanvasStore
      .getState()
      .pinRunToNewCanvas("run-leak");
    expect(useCanvasStore.getState().canvases).toHaveLength(2);

    useCanvasStore.getState().removeCanvas(pinnedCanvasId);
    const state = useCanvasStore.getState();
    expect(state.canvases).toHaveLength(1);
    expect(state.canvases[0].id).toBe(firstCanvasId);
    // No background-tasks panel remains.
    expect(
      state.openTabs.some((t) => t.toolPanelType === "background-tasks"),
    ).toBe(false);
    assertMirrorInvariant();
  });
});
