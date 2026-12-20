/**
 * Canvas Store — Tool-Panel Tabs (Track C2, 2026-06-01)
 *
 * Covers the heterogeneous tab-kind model: openToolPanel adds a `tool-panel`
 * tab BESIDE artifact tabs in the ACTIVE canvas, dedups per type, defaults
 * `kind` to artifact for existing openers, and keeps the denormalized mirror in
 * lockstep with the active canvas instance.
 *
 * Verifies VAL-C2-1.
 */

import { describe, test, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '@/stores/canvasStore'
import type { ToolPanelType } from '@/stores/canvasStore'

function resetStore() {
  useCanvasStore.getState().reset()
}

/** Active-tab-scoped mirror fields (mirror-invariant check). */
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

function assertMirrorInvariant() {
  const state = useCanvasStore.getState()
  if (state.canvases.length === 0) {
    expect(state.openTabs).toEqual([])
    expect(state.activeTabId).toBeNull()
    return
  }
  const active = state.canvases.find((c) => c.id === state.activeCanvasId)
  expect(active).toBeDefined()
  for (const k of MIRROR_KEYS) {
    expect((state as unknown as Record<string, unknown>)[k]).toBe(
      (active as unknown as Record<string, unknown>)[k],
    )
  }
}

describe('canvasStore tool-panel tabs (Track C2)', () => {
  beforeEach(resetStore)

  // ── tab-kind defaulting ─────────────────────────────────────────────

  describe('tab-kind defaulting', () => {
    test('C2-UNIT-001: artifact tabs opened via openFile have no tool-panel kind', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const tab = useCanvasStore.getState().openTabs[0]
      // kind is optional-with-default; an artifact tab is NOT 'tool-panel'.
      expect(tab.kind).not.toBe('tool-panel')
      expect(tab.toolPanelType).toBeUndefined()
    })
  })

  // ── openToolPanel ───────────────────────────────────────────────────

  describe('openToolPanel', () => {
    test('C2-UNIT-002: adds a tool-panel tab to the active canvas and makes it active', () => {
      useCanvasStore.getState().openToolPanel('diff')
      const state = useCanvasStore.getState()

      expect(state.openTabs).toHaveLength(1)
      const tab = state.openTabs[0]
      expect(tab.kind).toBe('tool-panel')
      expect(tab.toolPanelType).toBe('diff')
      expect(state.activeTabId).toBe(tab.id)
      expect(state.isCanvasOpen).toBe(true)
      // Synthesized Canvas 1 (lazy bootstrap from a fresh store).
      expect(state.canvases).toHaveLength(1)
      assertMirrorInvariant()
    })

    test('C2-UNIT-003: a tool-panel tab sits BESIDE an artifact tab in the same row (VAL-C2-1)', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      useCanvasStore.getState().openToolPanel('terminal')

      const tabs = useCanvasStore.getState().openTabs
      expect(tabs).toHaveLength(2)
      // Heterogeneous row: one artifact + one tool-panel, coexisting.
      const kinds = tabs.map((t) => t.kind ?? 'artifact')
      expect(kinds).toContain('artifact')
      expect(kinds).toContain('tool-panel')
      assertMirrorInvariant()
    })

    test('C2-UNIT-004: dedups by type — opening the same panel type switches instead of duplicating', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      useCanvasStore.getState().openToolPanel('diff')
      const firstDiffId = useCanvasStore.getState().activeTabId

      // Switch away to the artifact tab, then re-open diff.
      const artifactTab = useCanvasStore
        .getState()
        .openTabs.find((t) => t.kind !== 'tool-panel')!
      useCanvasStore.getState().switchTab(artifactTab.id)

      useCanvasStore.getState().openToolPanel('diff')
      const state = useCanvasStore.getState()

      // No duplicate diff panel; re-activated the existing one.
      const diffTabs = state.openTabs.filter(
        (t) => t.toolPanelType === 'diff',
      )
      expect(diffTabs).toHaveLength(1)
      expect(state.activeTabId).toBe(firstDiffId)
      assertMirrorInvariant()
    })

    test('C2-UNIT-005: distinct panel types each get their own tab', () => {
      const types: ToolPanelType[] = ['diff', 'terminal', 'files']
      for (const t of types) useCanvasStore.getState().openToolPanel(t)

      const tabs = useCanvasStore.getState().openTabs
      const panelTypes = tabs
        .filter((t) => t.kind === 'tool-panel')
        .map((t) => t.toolPanelType)
      expect(panelTypes).toEqual(types)
      assertMirrorInvariant()
    })

    test('C2-UNIT-006: tool-panel tabs are per-canvas (isolated across canvases)', () => {
      // C1: open a diff panel.
      useCanvasStore.getState().openToolPanel('diff')
      const c1Id = useCanvasStore.getState().activeCanvasId!
      expect(useCanvasStore.getState().openTabs).toHaveLength(1)

      // C2: empty, then open a different panel.
      const c2Id = useCanvasStore.getState().createCanvas()
      expect(useCanvasStore.getState().openTabs).toEqual([])
      useCanvasStore.getState().openToolPanel('terminal')

      // Back to C1 — only its diff panel; C2's terminal is isolated.
      useCanvasStore.getState().switchCanvas(c1Id)
      const c1 = useCanvasStore.getState()
      expect(c1.openTabs).toHaveLength(1)
      expect(c1.openTabs[0].toolPanelType).toBe('diff')
      assertMirrorInvariant()

      useCanvasStore.getState().switchCanvas(c2Id)
      const c2 = useCanvasStore.getState()
      expect(c2.openTabs).toHaveLength(1)
      expect(c2.openTabs[0].toolPanelType).toBe('terminal')
      assertMirrorInvariant()
    })

    test('C2-UNIT-007: honors an explicit title override', () => {
      useCanvasStore.getState().openToolPanel('plan', { title: 'My Plan' })
      const tab = useCanvasStore.getState().openTabs[0]
      expect(tab.fileName).toBe('My Plan')
      expect(tab.toolPanelType).toBe('plan')
    })
  })
})
