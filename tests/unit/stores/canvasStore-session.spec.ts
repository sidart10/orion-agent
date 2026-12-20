/**
 * Canvas Store — Session Scoping Tests
 * Phase 2: Per-Session Canvas State
 *
 * Tests for switchCanvasSession, setConversationId, and serializeCanvasState.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'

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

import { useCanvasStore, switchCanvasSession, serializeCanvasState } from '@/stores/canvasStore'
import type { CanvasStore } from '@/stores/canvasStore'
import { saveCanvasState, loadCanvasState } from '@/lib/canvas/canvas-persistence'
import type { CanvasStateToPersist } from '@/lib/canvas/canvas-persistence'

const mockSave = saveCanvasState as ReturnType<typeof vi.fn>
const mockLoad = loadCanvasState as ReturnType<typeof vi.fn>

describe('canvasStore - session scoping', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Reset store to initial state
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
  })

  // ── conversationId field ───────────────────────────────────────

  describe('conversationId field', () => {
    test('initial conversationId is null', () => {
      const state = useCanvasStore.getState()
      expect(state.conversationId).toBeNull()
    })

    test('setConversationId updates the field', () => {
      useCanvasStore.getState().setConversationId('conv_abc')
      expect(useCanvasStore.getState().conversationId).toBe('conv_abc')
    })

    test('setConversationId can be set to different value', () => {
      useCanvasStore.getState().setConversationId('conv_first')
      useCanvasStore.getState().setConversationId('conv_second')
      expect(useCanvasStore.getState().conversationId).toBe('conv_second')
    })
  })

  // ── serializeCanvasState ───────────────────────────────────────

  describe('serializeCanvasState', () => {
    test('serializes store state to CanvasStateToPersist', () => {
      useCanvasStore.setState({
        openTabs: [
          { id: 'tab1', filePath: '/test.md', fileName: 'test.md', extension: 'md', mode: 'document', isDirty: false, htmlContent: null },
        ],
        activeTabId: 'tab1',
        mode: 'document',
        activeFile: { filePath: '/test.md', fileName: 'test.md', extension: 'md' },
        isCanvasOpen: true,
      })

      const state = useCanvasStore.getState()
      const result = serializeCanvasState(state, 'conv_test')

      expect(result.conversationId).toBe('conv_test')
      expect(JSON.parse(result.openTabs)).toEqual([
        { id: 'tab1', filePath: '/test.md', fileName: 'test.md', extension: 'md', mode: 'document', isDirty: false, htmlContent: null },
      ])
      expect(result.activeTabId).toBe('tab1')
      expect(result.mode).toBe('document')
      expect(result.activeFilePath).toBe('/test.md')
      expect(result.widgetSpec).toBeNull()
      expect(result.widgetTitle).toBeNull()
      expect(result.isCanvasOpen).toBe(true)
    })

    test('serializes null activeFile to null activeFilePath', () => {
      useCanvasStore.setState({
        activeFile: null,
        mode: null,
        openTabs: [],
        activeTabId: null,
        isCanvasOpen: false,
      })

      const result = serializeCanvasState(useCanvasStore.getState(), 'conv_empty')
      expect(result.activeFilePath).toBeNull()
      expect(result.mode).toBeNull()
      expect(result.activeTabId).toBeNull()
    })

  })

  // ── switchCanvasSession ────────────────────────────────────────

  describe('switchCanvasSession', () => {
    test('saves current state before switching', async () => {
      // Set up current session with state
      useCanvasStore.setState({
        conversationId: 'conv_old',
        isCanvasOpen: true,
        mode: 'document',
        openTabs: [
          { id: 'tab1', filePath: '/old.md', fileName: 'old.md', extension: 'md', mode: 'document', isDirty: false, htmlContent: null },
        ],
        activeTabId: 'tab1',
        activeFile: { filePath: '/old.md', fileName: 'old.md', extension: 'md' },
      })

      mockLoad.mockResolvedValue(null)

      await switchCanvasSession('conv_new')

      // Should have saved old state
      expect(mockSave).toHaveBeenCalledTimes(1)
      const savedState = mockSave.mock.calls[0][0] as CanvasStateToPersist
      expect(savedState.conversationId).toBe('conv_old')
      expect(savedState.isCanvasOpen).toBe(true)
    })

    test('does not save if no current conversationId', async () => {
      // No current conversation
      useCanvasStore.setState({ conversationId: null })

      mockLoad.mockResolvedValue(null)

      await switchCanvasSession('conv_first')

      expect(mockSave).not.toHaveBeenCalled()
    })

    test('loads and restores saved state for new session', async () => {
      useCanvasStore.setState({ conversationId: null })

      const savedState: CanvasStateToPersist = {
        conversationId: 'conv_restored',
        openTabs: JSON.stringify([
          { id: 'tab-r', filePath: '/restored.md', fileName: 'restored.md', extension: 'md', mode: 'document', isDirty: false, htmlContent: null },
        ]),
        activeTabId: 'tab-r',
        mode: 'code',
        activeFilePath: '/restored.md',
        widgetSpec: null,
        widgetTitle: null,
        isCanvasOpen: true,
      }
      mockLoad.mockResolvedValue(savedState)

      await switchCanvasSession('conv_restored')

      const state = useCanvasStore.getState()
      expect(state.conversationId).toBe('conv_restored')
      expect(state.isCanvasOpen).toBe(true)
      expect(state.mode).toBe('code')
      expect(state.activeTabId).toBe('tab-r')
      expect(state.openTabs).toHaveLength(1)
      expect(state.openTabs[0].filePath).toBe('/restored.md')
    })

    test('clears canvas for fresh session (no saved state)', async () => {
      // Set up some existing state
      useCanvasStore.setState({
        conversationId: 'conv_old',
        isCanvasOpen: true,
        mode: 'document',
        openTabs: [
          { id: 'tab1', filePath: '/x.md', fileName: 'x.md', extension: 'md', mode: 'document', isDirty: false, htmlContent: null },
        ],
        activeTabId: 'tab1',
        activeFile: { filePath: '/x.md', fileName: 'x.md', extension: 'md' },
      })

      mockLoad.mockResolvedValue(null)

      await switchCanvasSession('conv_new_fresh')

      const state = useCanvasStore.getState()
      expect(state.conversationId).toBe('conv_new_fresh')
      expect(state.isCanvasOpen).toBe(false)
      expect(state.mode).toBeNull()
      expect(state.openTabs).toEqual([])
      expect(state.activeTabId).toBeNull()
      expect(state.activeFile).toBeNull()
      expect(state.isDirty).toBe(false)
    })

    test('handles load error gracefully (treats as fresh session)', async () => {
      useCanvasStore.setState({ conversationId: null })

      // loadCanvasState catches errors internally and returns null
      mockLoad.mockResolvedValue(null)

      await switchCanvasSession('conv_error')

      const state = useCanvasStore.getState()
      expect(state.conversationId).toBe('conv_error')
      expect(state.isCanvasOpen).toBe(false)
    })

    test('save-then-load sequence preserves round-trip', async () => {
      // Start with state
      useCanvasStore.setState({
        conversationId: 'conv_a',
        isCanvasOpen: true,
        mode: 'code',
        openTabs: [
          { id: 't1', filePath: '/a.ts', fileName: 'a.ts', extension: 'ts', mode: 'code', isDirty: true, htmlContent: null },
        ],
        activeTabId: 't1',
        activeFile: { filePath: '/a.ts', fileName: 'a.ts', extension: 'ts' },
      })

      // Capture what gets saved
      let savedPayload: CanvasStateToPersist | null = null
      mockSave.mockImplementation(async (state: CanvasStateToPersist) => {
        savedPayload = state
      })

      // On load for conv_b, return nothing (fresh)
      mockLoad.mockResolvedValueOnce(null)

      // Switch to conv_b (saves conv_a state)
      await switchCanvasSession('conv_b')

      // Now "switch back" to conv_a — return what was saved
      mockLoad.mockResolvedValueOnce(savedPayload)
      await switchCanvasSession('conv_a')

      const state = useCanvasStore.getState()
      expect(state.conversationId).toBe('conv_a')
      expect(state.isCanvasOpen).toBe(true)
      expect(state.mode).toBe('code')
      expect(state.openTabs).toHaveLength(1)
      expect(state.openTabs[0].filePath).toBe('/a.ts')
    })
  })
})
