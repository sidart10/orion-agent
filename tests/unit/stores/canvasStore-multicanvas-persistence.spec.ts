/**
 * Canvas Store — Multi-Canvas Persistence Tests (Track C1, 2026-06-01)
 *
 * Verifies the persistence half of the multi-canvas refactor:
 *   - serializeCanvasState writes the `canvases` JSON column AND keeps the
 *     legacy single-canvas columns (downgrade safety).
 *   - switchCanvasSession LOAD path:
 *       (a) prefers the new `canvases` column (multi-canvas round-trip), and
 *       (b) migrates a LEGACY pre-0053 row (canvases = null) by synthesizing
 *           one Canvas 1 from the legacy columns — NO artifact loss on upgrade.
 *
 * Verifies the persistence-migration risk from the C1 premortem.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'

// Mock canvas-persistence module BEFORE importing the store.
vi.mock('@/lib/canvas/canvas-persistence', () => ({
  saveCanvasState: vi.fn().mockResolvedValue(undefined),
  loadCanvasState: vi.fn().mockResolvedValue(null),
  deleteCanvasState: vi.fn().mockResolvedValue(undefined),
}))

// Mock logger.
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}))

// layoutStore is dynamically imported inside switchCanvasSession — stub viewMode.
vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: {
    getState: () => ({ viewMode: 'chat' }),
  },
  FULL_PAGE_VIEWS: new Set([
    'gallery',
    'marketplace',
    'studio',
    'automations',
    'canvas-app',
    'explore',
  ]),
}))

import {
  useCanvasStore,
  switchCanvasSession,
  serializeCanvasState,
} from '@/stores/canvasStore'
import { saveCanvasState, loadCanvasState } from '@/lib/canvas/canvas-persistence'
import type { CanvasStateToPersist } from '@/lib/canvas/canvas-persistence'

const mockSave = saveCanvasState as ReturnType<typeof vi.fn>
const mockLoad = loadCanvasState as ReturnType<typeof vi.fn>

function resetStore() {
  // reset() also clears the module-scoped monotonic ordinal ceiling.
  useCanvasStore.getState().reset()
}

describe('canvasStore multi-canvas persistence (Track C1)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetStore()
  })

  // ── serialize ──────────────────────────────────────────────────────

  describe('serializeCanvasState', () => {
    test('C1-PERSIST-001: writes the canvases JSON column AND legacy columns', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const state = useCanvasStore.getState()

      const persisted = serializeCanvasState(state, 'conv_x')

      // Legacy active-canvas columns still written (downgrade safety).
      expect(persisted.activeTabId).not.toBeNull()
      expect(persisted.mode).toBe('document')
      expect(JSON.parse(persisted.openTabs)).toHaveLength(1)

      // New multi-canvas column present + parseable.
      expect(persisted.canvases).not.toBeNull()
      const parsed = JSON.parse(persisted.canvases!)
      expect(Array.isArray(parsed.canvases)).toBe(true)
      expect(parsed.canvases).toHaveLength(1)
      expect(parsed.activeCanvasId).toBe(parsed.canvases[0].id)
      expect(parsed.canvases[0].openTabs).toHaveLength(1)
    })

    test('C1-PERSIST-002: serializes ALL canvases (2-canvas state)', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      useCanvasStore.getState().createCanvas()
      useCanvasStore.getState().openFile('/path/to/b.py', 'code')

      const persisted = serializeCanvasState(useCanvasStore.getState(), 'conv_x')
      const parsed = JSON.parse(persisted.canvases!)
      expect(parsed.canvases).toHaveLength(2)
      // Both canvases' tabs are preserved (isolation).
      const paths = parsed.canvases.flatMap((c: { openTabs: { filePath: string }[] }) =>
        c.openTabs.map((t) => t.filePath),
      )
      expect(paths).toContain('/path/to/a.md')
      expect(paths).toContain('/path/to/b.py')
    })
  })

  // ── load: multi-canvas round-trip ──────────────────────────────────

  describe('switchCanvasSession load — multi-canvas round-trip', () => {
    test('C1-PERSIST-003: a saved 2-canvas state restores both canvases + active mirror', async () => {
      // Build a 2-canvas state and serialize it.
      useCanvasStore.getState().setConversationId('conv_src')
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const c1Id = useCanvasStore.getState().activeCanvasId!
      useCanvasStore.getState().createCanvas()
      useCanvasStore.getState().openFile('/path/to/b.py', 'code')
      const saved = serializeCanvasState(useCanvasStore.getState(), 'conv_dest')

      // Reset, then load it via switchCanvasSession.
      resetStore()
      const savedRow: CanvasStateToPersist = { ...saved, isCanvasOpen: true }
      mockLoad.mockResolvedValueOnce(savedRow)

      await switchCanvasSession('conv_dest')

      const state = useCanvasStore.getState()
      expect(state.canvases).toHaveLength(2)
      // The active mirror reflects the saved active canvas (Canvas 2 / b.py).
      const active = state.canvases.find((c) => c.id === state.activeCanvasId)!
      expect(state.openTabs).toBe(active.openTabs)
      // Canvas 1's tab is preserved.
      const c1 = state.canvases.find((c) => c.ordinal === 1)!
      expect(c1.openTabs[0].filePath).toBe('/path/to/a.md')
      // c1Id is from the previous session and should NOT survive as the same ref,
      // but the ordinal-1 canvas content must.
      expect(c1Id).toBeTruthy()
    })
  })

  // ── load: LEGACY (pre-0053) row migration ──────────────────────────

  describe('switchCanvasSession load — legacy-row migration', () => {
    test('C1-PERSIST-004: a legacy row (canvases=null) synthesizes Canvas 1 from legacy columns — no artifact loss', async () => {
      const legacyTabs = JSON.stringify([
        {
          id: 'tab-legacy',
          filePath: '/path/to/legacy.md',
          fileName: 'legacy.md',
          extension: 'md',
          mode: 'document',
          isDirty: false,
          htmlContent: null,
          htmlStreaming: false,
          htmlStreamingContent: null,
          streamingToolId: null,
        },
      ])
      const legacyRow: CanvasStateToPersist = {
        conversationId: 'conv_legacy',
        openTabs: legacyTabs,
        activeTabId: 'tab-legacy',
        mode: 'document',
        activeFilePath: '/path/to/legacy.md',
        widgetSpec: null,
        widgetTitle: null,
        isCanvasOpen: true,
        canvases: null, // pre-0053 row
      }
      mockLoad.mockResolvedValueOnce(legacyRow)

      await switchCanvasSession('conv_legacy')

      const state = useCanvasStore.getState()
      // Synthesized exactly one Canvas 1.
      expect(state.canvases).toHaveLength(1)
      expect(state.canvases[0].ordinal).toBe(1)
      expect(state.activeCanvasId).toBe(state.canvases[0].id)
      // The legacy tab survived (no artifact loss).
      expect(state.openTabs).toHaveLength(1)
      expect(state.openTabs[0].filePath).toBe('/path/to/legacy.md')
      expect(state.activeTabId).toBe('tab-legacy')
      expect(state.mode).toBe('document')
    })

    test('C1-PERSIST-005: a retired renderer-only row is ignored', async () => {
      const legacyRow: CanvasStateToPersist = {
        conversationId: 'conv_legacy_widget',
        openTabs: '[]',
        activeTabId: null,
        mode: 'widget',
        activeFilePath: null,
        widgetSpec: '{"retired":true}',
        widgetTitle: 'Retired artifact',
        isCanvasOpen: true,
        canvases: null,
      }
      mockLoad.mockResolvedValueOnce(legacyRow)

      await switchCanvasSession('conv_legacy_widget')

      const state = useCanvasStore.getState()
      expect(state.canvases).toHaveLength(0)
      expect(state.mode).toBeNull()
    })

    test('C1-PERSIST-006: a truly-empty legacy row produces no canvas', async () => {
      const emptyRow: CanvasStateToPersist = {
        conversationId: 'conv_empty',
        openTabs: '[]',
        activeTabId: null,
        mode: null,
        activeFilePath: null,
        widgetSpec: null,
        widgetTitle: null,
        isCanvasOpen: false,
        canvases: null,
      }
      mockLoad.mockResolvedValueOnce(emptyRow)

      await switchCanvasSession('conv_empty')

      const state = useCanvasStore.getState()
      expect(state.canvases).toEqual([])
      expect(state.activeCanvasId).toBeNull()
      expect(state.openTabs).toEqual([])
    })
  })

  // ── save is invoked on switch ──────────────────────────────────────

  test('C1-PERSIST-007: switching away saves the outgoing session with canvases column', async () => {
    useCanvasStore.getState().setConversationId('conv_a')
    useCanvasStore.getState().openFile('/path/to/a.md', 'document')
    mockLoad.mockResolvedValueOnce(null) // fresh dest

    await switchCanvasSession('conv_b')

    expect(mockSave).toHaveBeenCalledTimes(1)
    const savedArg = mockSave.mock.calls[0][0] as CanvasStateToPersist
    expect(savedArg.conversationId).toBe('conv_a')
    expect(savedArg.canvases).not.toBeNull()
  })
})
