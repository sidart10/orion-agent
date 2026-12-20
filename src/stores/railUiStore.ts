/**
 * railUiStore — persisted UI state for the chat right-rail (ContextSidebar).
 *
 * WHY THIS EXISTS: opening a file flips `isCanvasOpen`, which switches AppShell
 * between its non-resizable and PanelGroup layout branches. Each branch renders
 * its OWN <ContextSidebar>, so React remounts it and any local `useState`
 * (view, collapsed sections/cards) resets to defaults — the rail visibly
 * "reverts to its first state" on every file click. Holding that state here
 * (persisted to localStorage) makes it survive the remount AND across sessions,
 * so a collapsed DOCS section stays collapsed.
 *
 * Source: right-sidebar polish pass 2026-06-05.
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type FilesView = 'type' | 'folders'

/** Width bounds for the resizable rail (px). */
export const RAIL_MIN_WIDTH = 280
export const RAIL_MAX_WIDTH = 520
export const RAIL_DEFAULT_WIDTH = 320

interface RailUiState {
  /** Files card lens. */
  filesView: FilesView
  setFilesView: (view: FilesView) => void

  /**
   * Collapsed flags keyed by a stable string:
   *   - `card:tasks` | `card:instructions` | `card:files` | `card:project`
   *   - `sec:<kind>` for by-type sections (doc/artifact/image/...)
   * Absent key = expanded (default).
   */
  collapsed: Record<string, boolean>
  toggleCollapsed: (key: string) => void

  /** Rail width in px (user-resizable, clamped to [MIN, MAX]). */
  width: number
  setWidth: (px: number) => void

  reset: () => void
}

const clampWidth = (px: number) =>
  Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, Math.round(px)))

export const useRailUiStore = create<RailUiState>()(
  persist(
    (set) => ({
      filesView: 'type',
      setFilesView: (filesView) => set({ filesView }),

      collapsed: {},
      toggleCollapsed: (key) =>
        set((s) => ({ collapsed: { ...s.collapsed, [key]: !s.collapsed[key] } })),

      width: RAIL_DEFAULT_WIDTH,
      setWidth: (px) => set({ width: clampWidth(px) }),

      reset: () => set({ filesView: 'type', collapsed: {}, width: RAIL_DEFAULT_WIDTH }),
    }),
    { name: 'orion-rail-ui' },
  ),
)
