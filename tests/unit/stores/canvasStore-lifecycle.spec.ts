/**
 * Canvas Store — Lifecycle Integration Tests
 * Phase 5: Auto-Save + Wiring
 *
 * Tests for debounced auto-save subscriber, cancelPendingSave, and the T1
 * race condition fix (rapid session switching).
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock canvas-persistence module BEFORE importing the store
vi.mock('@/lib/canvas/canvas-persistence', () => ({
  saveCanvasState: vi.fn().mockResolvedValue(undefined),
  loadCanvasState: vi.fn().mockResolvedValue(null),
  deleteCanvasState: vi.fn().mockResolvedValue(undefined),
}))

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  },
}))

import {
  useCanvasStore,
  switchCanvasSession,
  serializeCanvasState,
  cancelPendingSave,
} from '@/stores/canvasStore'
import type { CanvasStore } from '@/stores/canvasStore'
import { saveCanvasState, loadCanvasState } from '@/lib/canvas/canvas-persistence'
import type { CanvasStateToPersist } from '@/lib/canvas/canvas-persistence'

const mockSave = saveCanvasState as ReturnType<typeof vi.fn>
const mockLoad = loadCanvasState as ReturnType<typeof vi.fn>

function resetStore(): void {
  useCanvasStore.setState({
    conversationId: null,
    isCanvasOpen: false,
    mode: null,
    activeFile: null,
    isDirty: false,
    lastSaved: null,
    editorContent: null,
    pendingSetContent: null,
    workbookData: null,
    isCanvasFullscreen: false,
    openTabs: [],
    activeTabId: null,
  })
}

describe('canvasStore - lifecycle integration (Phase 5)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    cancelPendingSave()
    resetStore()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // ── Debounced auto-save subscriber ──────────────────────────────

  describe('debounced auto-save', () => {
    test('fires saveCanvasState after 1s when a persisted field changes', () => {
      // Bind to a session
      useCanvasStore.setState({ conversationId: 'conv_auto' })

      // Change a persisted field (isCanvasOpen)
      useCanvasStore.setState({ isCanvasOpen: true })

      // Should NOT have fired yet (debounce)
      expect(mockSave).not.toHaveBeenCalled()

      // Advance past the 1s debounce
      vi.advanceTimersByTime(1000)

      // Now it should have saved
      expect(mockSave).toHaveBeenCalledTimes(1)
      const savedState = mockSave.mock.calls[0][0] as CanvasStateToPersist
      expect(savedState.conversationId).toBe('conv_auto')
      expect(savedState.isCanvasOpen).toBe(true)
    })

    test('fires on openTabs change', () => {
      useCanvasStore.setState({ conversationId: 'conv_tabs' })

      const tabs = [
        { id: 'tab1', filePath: '/test.ts', fileName: 'test.ts', extension: 'ts', mode: 'code' as const, isDirty: false, htmlContent: null },
      ]
      useCanvasStore.setState({ openTabs: tabs })

      vi.advanceTimersByTime(1000)

      expect(mockSave).toHaveBeenCalledTimes(1)
      const saved = mockSave.mock.calls[0][0] as CanvasStateToPersist
      expect(JSON.parse(saved.openTabs)).toHaveLength(1)
    })

    test('fires on activeTabId change', () => {
      useCanvasStore.setState({ conversationId: 'conv_tab_switch' })

      useCanvasStore.setState({ activeTabId: 'tab-new' })

      vi.advanceTimersByTime(1000)

      expect(mockSave).toHaveBeenCalledTimes(1)
    })

    test('fires on mode change', () => {
      useCanvasStore.setState({ conversationId: 'conv_mode' })

      useCanvasStore.setState({ mode: 'code' })

      vi.advanceTimersByTime(1000)

      expect(mockSave).toHaveBeenCalledTimes(1)
    })

    test('fires on activeFile change', () => {
      useCanvasStore.setState({ conversationId: 'conv_file' })

      useCanvasStore.setState({
        activeFile: { filePath: '/new.md', fileName: 'new.md', extension: 'md' },
      })

      vi.advanceTimersByTime(1000)

      expect(mockSave).toHaveBeenCalledTimes(1)
    })

    test('does NOT fire on editorContent change (non-persisted)', () => {
      useCanvasStore.setState({ conversationId: 'conv_no_fire' })

      useCanvasStore.setState({ editorContent: { text: 'hello' } })

      vi.advanceTimersByTime(2000)

      expect(mockSave).not.toHaveBeenCalled()
    })

    test('does NOT fire on isDirty change (non-persisted)', () => {
      useCanvasStore.setState({ conversationId: 'conv_no_dirty' })

      useCanvasStore.setState({ isDirty: true })

      vi.advanceTimersByTime(2000)

      expect(mockSave).not.toHaveBeenCalled()
    })

    test('does NOT fire when no conversationId is set', () => {
      // No conversationId set
      useCanvasStore.setState({ isCanvasOpen: true })

      vi.advanceTimersByTime(2000)

      expect(mockSave).not.toHaveBeenCalled()
    })

    test('debounces rapid changes into a single save', () => {
      useCanvasStore.setState({ conversationId: 'conv_debounce' })

      // Rapid sequence of changes
      useCanvasStore.setState({ isCanvasOpen: true })
      vi.advanceTimersByTime(200)
      useCanvasStore.setState({ mode: 'code' })
      vi.advanceTimersByTime(200)
      useCanvasStore.setState({ activeTabId: 'tab-x' })
      vi.advanceTimersByTime(200)

      // Only 600ms total — should not have fired yet
      expect(mockSave).not.toHaveBeenCalled()

      // Advance past the 1s debounce from the LAST change
      vi.advanceTimersByTime(800)

      // Single save with the latest state
      expect(mockSave).toHaveBeenCalledTimes(1)
      const saved = mockSave.mock.calls[0][0] as CanvasStateToPersist
      expect(saved.isCanvasOpen).toBe(true)
      expect(saved.mode).toBe('code')
      expect(saved.activeTabId).toBe('tab-x')
    })
  })

  // ── cancelPendingSave ───────────────────────────────────────────

  describe('cancelPendingSave', () => {
    test('prevents a queued auto-save from firing', () => {
      useCanvasStore.setState({ conversationId: 'conv_cancel' })
      useCanvasStore.setState({ isCanvasOpen: true })

      // Cancel before the debounce fires
      cancelPendingSave()

      vi.advanceTimersByTime(2000)

      expect(mockSave).not.toHaveBeenCalled()
    })

    test('is safe to call when no save is pending', () => {
      // Should not throw
      expect(() => cancelPendingSave()).not.toThrow()
    })
  })

  // ── T1 Race Condition Fix ───────────────────────────────────────

  describe('T1: debounce race condition on rapid session switch', () => {
    test('switchCanvasSession calls cancelPendingSave before save+load', async () => {
      // Set up session A with pending debounced save
      useCanvasStore.setState({
        conversationId: 'conv_A',
        isCanvasOpen: true,
        mode: 'document',
        openTabs: [],
        activeTabId: null,
        activeFile: null,
      })

      // Trigger a debounced save by changing a persisted field
      useCanvasStore.setState({ mode: 'code' })

      // Now immediately switch sessions — the pending save for conv_A should be cancelled
      mockLoad.mockResolvedValue(null)
      await switchCanvasSession('conv_B')

      // The debounced save from the mode change should have been cancelled
      vi.advanceTimersByTime(2000)

      // mockSave should have been called exactly ONCE — for the switchCanvasSession
      // immediate save of conv_A, NOT for the debounced auto-save
      expect(mockSave).toHaveBeenCalledTimes(1)
      const savedState = mockSave.mock.calls[0][0] as CanvasStateToPersist
      expect(savedState.conversationId).toBe('conv_A')
    })

    test('T1 snapshot: stale debounce does not overwrite new session data', async () => {
      // Session A: open canvas with a file
      useCanvasStore.setState({
        conversationId: 'conv_A',
        isCanvasOpen: true,
        mode: 'document',
        openTabs: [
          { id: 'tabA', filePath: '/a.md', fileName: 'a.md', extension: 'md', mode: 'document' as const, isDirty: false, htmlContent: null },
        ],
        activeTabId: 'tabA',
        activeFile: { filePath: '/a.md', fileName: 'a.md', extension: 'md' },
      })

      // Change something to trigger debounced save
      useCanvasStore.setState({ mode: 'code' })

      // Rapidly switch to B
      const sessionBState: CanvasStateToPersist = {
        conversationId: 'conv_B',
        openTabs: JSON.stringify([
          { id: 'tabB', filePath: '/b.ts', fileName: 'b.ts', extension: 'ts', mode: 'code', isDirty: false },
        ]),
        activeTabId: 'tabB',
        mode: 'code',
        activeFilePath: '/b.ts',
        isCanvasOpen: true,
      }
      mockLoad.mockResolvedValue(sessionBState)
      await switchCanvasSession('conv_B')

      // Clear mock to track only future calls
      mockSave.mockClear()

      // Advance timers — the stale debounce should NOT fire
      vi.advanceTimersByTime(2000)

      // No stale save should have occurred
      expect(mockSave).not.toHaveBeenCalled()

      // Store should reflect session B, not session A
      const state = useCanvasStore.getState()
      expect(state.conversationId).toBe('conv_B')
      expect(state.openTabs[0].filePath).toBe('/b.ts')
    })

    test('rapid A->B->A preserves A state correctly', async () => {
      // Session A initial state
      const sessionAData: CanvasStateToPersist = {
        conversationId: 'conv_A',
        openTabs: JSON.stringify([
          { id: 'tabA', filePath: '/a.md', fileName: 'a.md', extension: 'md', mode: 'document', isDirty: false },
        ]),
        activeTabId: 'tabA',
        mode: 'document',
        activeFilePath: '/a.md',
        isCanvasOpen: true,
      }

      // Start with session A
      useCanvasStore.setState({
        conversationId: 'conv_A',
        isCanvasOpen: true,
        mode: 'document',
        openTabs: [
          { id: 'tabA', filePath: '/a.md', fileName: 'a.md', extension: 'md', mode: 'document' as const, isDirty: false, htmlContent: null },
        ],
        activeTabId: 'tabA',
        activeFile: { filePath: '/a.md', fileName: 'a.md', extension: 'md' },
        widgetSpec: null,
        widgetTitle: null,
      })

      // Capture what gets saved for A when switching to B
      let capturedAState: CanvasStateToPersist | null = null
      mockSave.mockImplementation(async (state: CanvasStateToPersist) => {
        if (state.conversationId === 'conv_A') {
          capturedAState = state
        }
      })

      // Switch A -> B (fresh session)
      mockLoad.mockResolvedValueOnce(null)
      await switchCanvasSession('conv_B')

      // Switch B -> A (load saved A state)
      mockLoad.mockResolvedValueOnce(capturedAState)
      await switchCanvasSession('conv_A')

      // Advance timers to flush any pending debounces
      vi.advanceTimersByTime(2000)

      // A's state should be correctly restored
      const state = useCanvasStore.getState()
      expect(state.conversationId).toBe('conv_A')
      expect(state.isCanvasOpen).toBe(true)
      expect(state.mode).toBe('document')
      expect(state.openTabs).toHaveLength(1)
      expect(state.openTabs[0].filePath).toBe('/a.md')
    })
  })

  // ── Auto-save error handling ────────────────────────────────────

  describe('auto-save error handling', () => {
    test('logs warning on save failure but does not throw', () => {
      mockSave.mockRejectedValueOnce(new Error('DB write failed'))

      useCanvasStore.setState({ conversationId: 'conv_err' })
      useCanvasStore.setState({ isCanvasOpen: true })

      vi.advanceTimersByTime(1000)

      // Save was called (and failed), but the store continues working
      expect(mockSave).toHaveBeenCalledTimes(1)
    })
  })
})
