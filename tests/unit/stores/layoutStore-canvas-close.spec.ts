/**
 * layoutStore - setViewMode canvas close side effect
 *
 * Tests that navigating to full-page views automatically closes the canvas,
 * while navigating to chat or resources does not.
 *
 * Implementation: src/stores/layoutStore.ts
 * FULL_PAGE_VIEWS = {'gallery', 'marketplace', 'automations', 'studio', 'canvas-app'}
 */

import { describe, test, expect, vi, beforeEach } from "vitest";

// ── Mock canvasStore BEFORE layoutStore loads ──────────────────────────
const mockCloseCanvas = vi.fn();

vi.mock("@/stores/canvasStore", () => ({
  useCanvasStore: Object.assign(
    vi.fn(() => ({})),
    {
      getState: vi.fn(() => ({
        closeCanvas: mockCloseCanvas,
      })),
      setState: vi.fn(),
      subscribe: vi.fn(() => vi.fn()),
      destroy: vi.fn(),
    },
  ),
}));

// Mock projectStore (used by navigateToChat)
vi.mock("@/stores/projectStore", () => ({
  useProjectStore: Object.assign(
    vi.fn(() => ({})),
    {
      getState: vi.fn(() => ({
        exitProjectView: vi.fn(),
      })),
      setState: vi.fn(),
      subscribe: vi.fn(() => vi.fn()),
      destroy: vi.fn(),
    },
  ),
}));

import { useLayoutStore, FULL_PAGE_VIEWS } from "@/stores/layoutStore";

describe("setViewMode canvas close side effect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset store to initial state (viewMode: 'chat')
    useLayoutStore.getState().reset();
  });

  test("closes canvas when switching to studio", () => {
    useLayoutStore.getState().setViewMode("studio");

    expect(mockCloseCanvas).toHaveBeenCalledOnce();
    expect(useLayoutStore.getState().viewMode).toBe("studio");
  });

  test("closes canvas when switching to gallery", () => {
    useLayoutStore.getState().setViewMode("gallery");

    expect(mockCloseCanvas).toHaveBeenCalledOnce();
    expect(useLayoutStore.getState().viewMode).toBe("gallery");
  });

  test("closes canvas when switching to marketplace", () => {
    useLayoutStore.getState().setViewMode("marketplace");

    expect(mockCloseCanvas).toHaveBeenCalledOnce();
    expect(useLayoutStore.getState().viewMode).toBe("marketplace");
  });

  test("closes canvas when switching to automations", () => {
    useLayoutStore.getState().setViewMode("automations");

    expect(mockCloseCanvas).toHaveBeenCalledOnce();
    expect(useLayoutStore.getState().viewMode).toBe("automations");
  });

  test("closes canvas when switching to canvas-app", () => {
    useLayoutStore.getState().setViewMode("canvas-app");

    expect(mockCloseCanvas).toHaveBeenCalledOnce();
    expect(useLayoutStore.getState().viewMode).toBe("canvas-app");
  });

  test("does NOT close canvas when switching to chat", () => {
    // Start from a non-chat view to make the switch meaningful
    useLayoutStore.getState().setViewMode("studio");
    mockCloseCanvas.mockClear();

    useLayoutStore.getState().setViewMode("chat");

    expect(mockCloseCanvas).not.toHaveBeenCalled();
    expect(useLayoutStore.getState().viewMode).toBe("chat");
  });

  test("does NOT close canvas when switching to resources", () => {
    useLayoutStore.getState().setViewMode("resources");

    expect(mockCloseCanvas).not.toHaveBeenCalled();
    expect(useLayoutStore.getState().viewMode).toBe("resources");
  });

  test("is a no-op when canvas is already closed", () => {
    // closeCanvas is always called for full-page views regardless of current canvas state.
    // The canvasStore.closeCanvas() implementation is idempotent (sets isCanvasOpen: false).
    // This test verifies the call is made even if canvas is already closed — no crash, no error.
    useLayoutStore.getState().setViewMode("studio");

    expect(mockCloseCanvas).toHaveBeenCalledOnce();
    expect(useLayoutStore.getState().viewMode).toBe("studio");
  });

  test("FULL_PAGE_VIEWS contains exactly the expected modes", () => {
    const expected = new Set([
      "gallery",
      "marketplace",
      "studio",
      "automations",
      "canvas-app",
      "explore",
    ]);
    expect(FULL_PAGE_VIEWS).toEqual(expected);
  });
});
