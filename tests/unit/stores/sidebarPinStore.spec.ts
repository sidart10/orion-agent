/**
 * Sidebar Pin Store Tests
 *
 * Tests the Zustand store backing the sidebar's Pinned group (Phase 2 —
 * pin/unpin + reorder, optimistic with rollback on IPC failure).
 *
 * @see src/stores/sidebarPinStore.ts
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// =============================================================================
// Mock Setup
// =============================================================================

vi.mock("@/lib/ipc/sidebarPins", () => ({
  listSidebarPins: vi.fn(),
  setSidebarPin: vi.fn(),
  reorderSidebarPins: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

import {
  listSidebarPins,
  setSidebarPin,
  reorderSidebarPins,
  type SidebarPin,
} from "@/lib/ipc/sidebarPins";

import { useSidebarPinStore } from "@/stores/sidebarPinStore";

const PIN_A: SidebarPin = { kind: "project", id: "a", pinnedAt: "t1" };
const PIN_B: SidebarPin = { kind: "session", id: "b", pinnedAt: "t2" };
const PIN_C: SidebarPin = { kind: "project", id: "c", pinnedAt: "t3" };

describe("sidebarPinStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSidebarPinStore.getState().reset();
  });

  describe("loadPins", () => {
    it("populates pins and sets pinsLoaded", async () => {
      vi.mocked(listSidebarPins).mockResolvedValue([PIN_A, PIN_B]);

      await useSidebarPinStore.getState().loadPins();

      expect(listSidebarPins).toHaveBeenCalledOnce();
      expect(useSidebarPinStore.getState().pins).toEqual([PIN_A, PIN_B]);
      expect(useSidebarPinStore.getState().pinsLoaded).toBe(true);
    });
  });

  describe("togglePin", () => {
    it("optimistically appends and calls setSidebarPin on pin", async () => {
      vi.mocked(setSidebarPin).mockResolvedValue([PIN_A]);

      await useSidebarPinStore.getState().togglePin("project", "a", true);

      expect(setSidebarPin).toHaveBeenCalledWith("project", "a", true);
      const pins = useSidebarPinStore.getState().pins;
      expect(pins).toHaveLength(1);
      expect(pins[0].kind).toBe("project");
      expect(pins[0].id).toBe("a");
    });

    it("optimistically removes the matching pin on unpin", async () => {
      useSidebarPinStore.setState({ pins: [PIN_A, PIN_B], pinsLoaded: true });
      vi.mocked(setSidebarPin).mockResolvedValue([PIN_B]);

      await useSidebarPinStore.getState().togglePin("project", "a", false);

      expect(setSidebarPin).toHaveBeenCalledWith("project", "a", false);
      expect(useSidebarPinStore.getState().pins).toEqual([PIN_B]);
    });

    it("rolls back to the prior state when setSidebarPin rejects", async () => {
      useSidebarPinStore.setState({ pins: [PIN_A], pinsLoaded: true });
      vi.mocked(setSidebarPin).mockRejectedValue(new Error("IPC failure"));

      await useSidebarPinStore.getState().togglePin("session", "b", true);

      // Optimistic add was reverted — back to the original single pin.
      expect(useSidebarPinStore.getState().pins).toEqual([PIN_A]);
    });
  });

  describe("reorder", () => {
    it("optimistically reorders known ids first, unknown appended", async () => {
      useSidebarPinStore.setState({
        pins: [PIN_A, PIN_B, PIN_C],
        pinsLoaded: true,
      });
      vi.mocked(reorderSidebarPins).mockResolvedValue([PIN_B, PIN_A, PIN_C]);

      // Only mention b and a; c is unknown to the order and must survive last.
      await useSidebarPinStore.getState().reorder(["b", "a"]);

      expect(reorderSidebarPins).toHaveBeenCalledWith(["b", "a"]);
      const ids = useSidebarPinStore.getState().pins.map((p) => p.id);
      expect(ids).toEqual(["b", "a", "c"]);
    });

    it("rolls back to the prior order when reorderSidebarPins rejects", async () => {
      useSidebarPinStore.setState({
        pins: [PIN_A, PIN_B, PIN_C],
        pinsLoaded: true,
      });
      vi.mocked(reorderSidebarPins).mockRejectedValue(new Error("IPC failure"));

      await useSidebarPinStore.getState().reorder(["c", "b", "a"]);

      expect(useSidebarPinStore.getState().pins).toEqual([
        PIN_A,
        PIN_B,
        PIN_C,
      ]);
    });
  });

  describe("isPinned", () => {
    it("returns true when a matching kind+id pin exists, false otherwise", () => {
      useSidebarPinStore.setState({ pins: [PIN_A], pinsLoaded: true });

      expect(useSidebarPinStore.getState().isPinned("project", "a")).toBe(true);
      // Same id, different kind — not a match.
      expect(useSidebarPinStore.getState().isPinned("session", "a")).toBe(false);
      expect(useSidebarPinStore.getState().isPinned("project", "z")).toBe(false);
    });
  });

  describe("reset", () => {
    it("clears pins and pinsLoaded", () => {
      useSidebarPinStore.setState({ pins: [PIN_A, PIN_B], pinsLoaded: true });

      useSidebarPinStore.getState().reset();

      expect(useSidebarPinStore.getState().pins).toEqual([]);
      expect(useSidebarPinStore.getState().pinsLoaded).toBe(false);
    });
  });
});
