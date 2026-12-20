/**
 * Sidebar Pin Store — pin state for the sidebar's Pinned group (Phase 2).
 *
 * Pins are loaded from the vault registry (`.orion/sidebar-pins.yaml`) via
 * IPC; `togglePin` and `reorder` are optimistic with rollback on failure.
 * Pins are PER-VAULT — `reset()` (called from store-reset on sign-out) must
 * clear them so one vault's pins never leak into another.
 *
 * Pins are keyed by a STABLE id (project / session id), NOT a path, so a
 * renamed/moved entity keeps its pin.
 */

import { create } from "zustand";
import {
  listSidebarPins,
  setSidebarPin,
  reorderSidebarPins,
  type SidebarPin,
  type SidebarPinKind,
} from "@/lib/ipc/sidebarPins";
import { logger } from "@/lib/logger";

interface SidebarPinState {
  pins: SidebarPin[];
  pinsLoaded: boolean;

  /** Load pins from the vault registry (idempotent; swallows errors). */
  loadPins: () => Promise<void>;
  /** Optimistically pin/unpin one item; rolls back on IPC failure. */
  togglePin: (
    kind: SidebarPinKind,
    id: string,
    pinned: boolean,
  ) => Promise<void>;
  /** Optimistically reorder pins to match `orderedIds`; rolls back on failure. */
  reorder: (orderedIds: string[]) => Promise<void>;
  isPinned: (kind: SidebarPinKind, id: string) => boolean;
  /** Sign-out reset (wired in lib/store-reset.ts). */
  reset: () => void;
}

export const useSidebarPinStore = create<SidebarPinState>((set, get) => ({
  pins: [],
  pinsLoaded: false,

  loadPins: async () => {
    const pins = await listSidebarPins();
    set({ pins, pinsLoaded: true });
  },

  togglePin: async (kind, id, pinned) => {
    const before = get().pins;
    // Optimistic update
    const optimistic = pinned
      ? [...before, { kind, id, pinnedAt: new Date().toISOString() }]
      : before.filter((p) => !(p.kind === kind && p.id === id));
    set({ pins: optimistic });
    try {
      const pins = await setSidebarPin(kind, id, pinned);
      set({ pins });
    } catch (error) {
      logger.error("[Sidebar] togglePin failed, rolling back:", error);
      set({ pins: before });
    }
  },

  reorder: async (orderedIds) => {
    const before = get().pins;
    // Optimistic reorder: known ids first (in order), unknown appended.
    const byId = new Map(before.map((p) => [p.id, p]));
    const seen = new Set<string>();
    const optimistic: SidebarPin[] = [];
    for (const id of orderedIds) {
      const pin = byId.get(id);
      if (pin && !seen.has(id)) {
        optimistic.push(pin);
        seen.add(id);
      }
    }
    for (const pin of before) {
      if (!seen.has(pin.id)) {
        optimistic.push(pin);
        seen.add(pin.id);
      }
    }
    set({ pins: optimistic });
    try {
      const pins = await reorderSidebarPins(orderedIds);
      set({ pins });
    } catch (error) {
      logger.error("[Sidebar] reorder failed, rolling back:", error);
      set({ pins: before });
    }
  },

  isPinned: (kind, id) =>
    get().pins.some((p) => p.kind === kind && p.id === id),

  reset: () =>
    set({
      pins: [],
      pinsLoaded: false,
    }),
}));
