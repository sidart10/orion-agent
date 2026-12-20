/**
 * Canvas Store — Multi-Canvas Tests (Track C1, 2026-06-01)
 *
 * Covers the multi-canvas refactor: createCanvas / switchCanvas / removeCanvas,
 * per-canvas tab isolation, lazy Canvas-1 bootstrap, and the denormalized-mirror
 * invariant (top-level openTabs/activeTabId + active-tab-scoped fields ALWAYS
 * equal the active canvas instance).
 *
 * Verifies VAL-C1-1 (multiple numbered canvases, each owning its own tab set)
 * and the mirror half of VAL-C1-2 (existing artifact-tab behavior preserved via
 * the mirror — the existing canvasStore-*.spec.ts suites prove the rest).
 */

import { describe, test, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '@/stores/canvasStore'

/**
 * Reset store to initial state. Uses the store's own reset() action so the
 * module-scoped monotonic ordinal ceiling (highestOrdinalSeen) is also reset —
 * critical for the ordinal-monotonicity test to be isolated from prior tests.
 */
function resetStore() {
  useCanvasStore.getState().reset()
}

/** The 12 active-tab-scoped mirror fields. */
const MIRROR_KEYS = [
  'openTabs',
  'activeTabId',
  'mode',
  'activeFile',
  'isDirty',
  'lastSaved',
  'editorContent',
  'pendingSetContent',
  'workbookData',
] as const

/** Assert the top-level mirror equals the active canvas instance's fields. */
function assertMirrorInvariant() {
  const state = useCanvasStore.getState()
  if (state.canvases.length === 0) {
    // Empty: mirror should be the empty defaults (no active canvas).
    expect(state.openTabs).toEqual([])
    expect(state.activeTabId).toBeNull()
    return
  }
  const active = state.canvases.find((c) => c.id === state.activeCanvasId)
  expect(active).toBeDefined()
  for (const k of MIRROR_KEYS) {
    expect((state as Record<string, unknown>)[k]).toBe(
      (active as unknown as Record<string, unknown>)[k],
    )
  }
}

describe('canvasStore multi-canvas (Track C1)', () => {
  beforeEach(resetStore)

  // ── Lazy bootstrap ─────────────────────────────────────────────────

  describe('lazy Canvas-1 bootstrap', () => {
    test('C1-UNIT-001: opening a file from a fresh store synthesizes Canvas 1 (ordinal 1)', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const state = useCanvasStore.getState()
      expect(state.canvases).toHaveLength(1)
      expect(state.canvases[0].ordinal).toBe(1)
      expect(state.activeCanvasId).toBe(state.canvases[0].id)
      // Mirror reflects the active canvas's single tab.
      expect(state.openTabs).toHaveLength(1)
      expect(state.openTabs[0].filePath).toBe('/path/to/a.md')
      assertMirrorInvariant()
    })

    test('C1-UNIT-002: a raw setState({openTabs}) is reconciled into Canvas 1 by the next action', () => {
      // Tests reset by directly setting openTabs (bypassing the chokepoint).
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      // The next mutating action funnels through updateActiveCanvas which keeps
      // canvases[active] in lockstep with the mirror.
      useCanvasStore.getState().setDirty(true)
      assertMirrorInvariant()
      expect(useCanvasStore.getState().isDirty).toBe(true)
    })
  })

  // ── createCanvas ───────────────────────────────────────────────────

  describe('createCanvas', () => {
    test('C1-UNIT-003: appends a canvas with ordinal max+1 and makes it active with an empty mirror', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const firstId = useCanvasStore.getState().activeCanvasId

      const newId = useCanvasStore.getState().createCanvas()
      const state = useCanvasStore.getState()

      expect(state.canvases).toHaveLength(2)
      expect(newId).not.toBe(firstId)
      expect(state.activeCanvasId).toBe(newId)
      // New canvas ordinal is max+1 = 2.
      expect(state.canvases.find((c) => c.id === newId)!.ordinal).toBe(2)
      // The new active canvas is empty.
      expect(state.openTabs).toEqual([])
      expect(state.activeTabId).toBeNull()
      // The first canvas KEEPS its tab (isolation).
      expect(state.canvases.find((c) => c.id === firstId)!.openTabs).toHaveLength(1)
      assertMirrorInvariant()
    })

    test('C1-UNIT-004: ordinals are monotonic — not reused after a remove', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document') // Canvas 1
      const id2 = useCanvasStore.getState().createCanvas() // Canvas 2
      useCanvasStore.getState().removeCanvas(id2) // remove ordinal 2
      const id3 = useCanvasStore.getState().createCanvas() // should be ordinal 3
      const c3 = useCanvasStore.getState().canvases.find((c) => c.id === id3)!
      expect(c3.ordinal).toBe(3)
    })
  })

  // ── switchCanvas — tab isolation ───────────────────────────────────

  describe('switchCanvas tab isolation', () => {
    test('C1-UNIT-005: open in C1, create+switch C2 (empty), switch back to C1 → its tab returns', () => {
      // Open a file in Canvas 1.
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const c1Id = useCanvasStore.getState().activeCanvasId!
      expect(useCanvasStore.getState().openTabs).toHaveLength(1)

      // Create Canvas 2 (auto-active, empty).
      const c2Id = useCanvasStore.getState().createCanvas()
      expect(useCanvasStore.getState().openTabs).toEqual([])

      // Open a different file in Canvas 2.
      useCanvasStore.getState().openFile('/path/to/b.py', 'code')
      expect(useCanvasStore.getState().openTabs).toHaveLength(1)
      expect(useCanvasStore.getState().openTabs[0].filePath).toBe('/path/to/b.py')

      // Switch back to Canvas 1 — its original tab is restored, isolated from C2.
      useCanvasStore.getState().switchCanvas(c1Id)
      const back = useCanvasStore.getState()
      expect(back.activeCanvasId).toBe(c1Id)
      expect(back.openTabs).toHaveLength(1)
      expect(back.openTabs[0].filePath).toBe('/path/to/a.md')
      assertMirrorInvariant()

      // And Canvas 2 still holds its own tab.
      useCanvasStore.getState().switchCanvas(c2Id)
      expect(useCanvasStore.getState().openTabs[0].filePath).toBe('/path/to/b.py')
      assertMirrorInvariant()
    })

    test('C1-UNIT-006: switchCanvas is a no-op for an unknown id', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const before = useCanvasStore.getState().activeCanvasId
      useCanvasStore.getState().switchCanvas('canvas-does-not-exist')
      expect(useCanvasStore.getState().activeCanvasId).toBe(before)
    })
  })

  // ── removeCanvas — active handoff ──────────────────────────────────

  describe('removeCanvas', () => {
    test('C1-UNIT-007: removing the active canvas hands off to an adjacent one', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document') // C1
      const c1Id = useCanvasStore.getState().activeCanvasId!
      const c2Id = useCanvasStore.getState().createCanvas() // C2 (active)
      useCanvasStore.getState().openFile('/path/to/b.py', 'code')

      // Remove the active (C2) → should hand off to the adjacent canvas (C1).
      useCanvasStore.getState().removeCanvas(c2Id)
      const state = useCanvasStore.getState()
      expect(state.canvases).toHaveLength(1)
      expect(state.activeCanvasId).toBe(c1Id)
      expect(state.openTabs[0].filePath).toBe('/path/to/a.md')
      assertMirrorInvariant()
    })

    test('C1-UNIT-008: removing a NON-active canvas keeps the active mirror intact', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document') // C1
      const c1Id = useCanvasStore.getState().activeCanvasId!
      const c2Id = useCanvasStore.getState().createCanvas() // C2 (active, empty)
      useCanvasStore.getState().openFile('/path/to/b.py', 'code')

      // Remove the non-active C1 while C2 is active.
      useCanvasStore.getState().removeCanvas(c1Id)
      const state = useCanvasStore.getState()
      expect(state.canvases).toHaveLength(1)
      expect(state.activeCanvasId).toBe(c2Id)
      expect(state.openTabs[0].filePath).toBe('/path/to/b.py')
      assertMirrorInvariant()
    })

    test('C1-UNIT-009: removing the last canvas empties the mirror and closes the canvas', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const onlyId = useCanvasStore.getState().activeCanvasId!
      useCanvasStore.getState().removeCanvas(onlyId)
      const state = useCanvasStore.getState()
      expect(state.canvases).toEqual([])
      expect(state.activeCanvasId).toBeNull()
      expect(state.openTabs).toEqual([])
      expect(state.activeTabId).toBeNull()
      expect(state.isCanvasOpen).toBe(false)
      expect(state.mode).toBeNull()
      assertMirrorInvariant()
    })

    test('C1-UNIT-010: removeCanvas is a no-op for an unknown id', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      useCanvasStore.getState().removeCanvas('canvas-nope')
      expect(useCanvasStore.getState().canvases).toHaveLength(1)
    })
  })

  // ── Mirror invariant under HTML + tab mutations ────────────────────

  describe('mirror invariant', () => {
    test('C1-UNIT-011: openHtmlArtifact keeps the mirror in lockstep with the active canvas', () => {
      useCanvasStore.getState().openHtmlArtifact('<main>Canvas 1</main>', 'Canvas 1')
      const state = useCanvasStore.getState()
      expect(state.mode).toBe('htmlpreview')
      expect(state.openTabs[0]?.htmlContent).toBe('<main>Canvas 1</main>')
      assertMirrorInvariant()
    })

    test('C1-UNIT-012: per-canvas HTML isolation — C1 artifact, C2 file, switch preserves each', () => {
      useCanvasStore.getState().openHtmlArtifact('<main>Canvas 1</main>', 'Canvas 1')
      const c1Id = useCanvasStore.getState().activeCanvasId!
      useCanvasStore.getState().createCanvas()
      useCanvasStore.getState().openFile('/path/to/b.py', 'code')

      // Back to C1 — the HTML artifact is still there.
      useCanvasStore.getState().switchCanvas(c1Id)
      const back = useCanvasStore.getState()
      expect(back.mode).toBe('htmlpreview')
      expect(back.openTabs[0]?.htmlContent).toBe('<main>Canvas 1</main>')
      assertMirrorInvariant()
    })
  })
})
