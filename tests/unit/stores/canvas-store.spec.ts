/**
 * Canvas Store Unit Tests
 * Story 1.6: Canvas Column Placeholder
 * Story 7.1: Canvas Modes + File Tracking
 * Story 3.5: Multi-File Tab Infrastructure
 *
 * Tests for the Zustand canvas store that manages canvas state.
 */

import { describe, test, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '@/stores/canvasStore'

/** Reset store to initial state */
function resetStore() {
  useCanvasStore.getState().editorRef.current = null
  useCanvasStore.setState({
    isCanvasOpen: false,
    isCanvasFullscreen: false,
    mode: null,
    activeFile: null,
    isDirty: false,
    lastSaved: null,
    editorContent: null,
    pendingSetContent: null,
    openTabs: [],
    activeTabId: null,
  })
}

describe('canvasStore', () => {
  beforeEach(resetStore)

  // ── Legacy visibility tests (Story 1.6) ──────────────────────────

  describe('visibility (Story 1.6)', () => {
    test('1.6-UNIT-001: initial state is closed', () => {
      const { isCanvasOpen } = useCanvasStore.getState()
      expect(isCanvasOpen).toBe(false)
    })

    test('1.6-UNIT-002: openCanvas sets isCanvasOpen to true', () => {
      const store = useCanvasStore.getState()
      store.openCanvas()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(true)
    })

    test('1.6-UNIT-003: closeCanvas sets isCanvasOpen to false', () => {
      useCanvasStore.setState({ isCanvasOpen: true })
      useCanvasStore.getState().closeCanvas()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(false)
    })

    test('1.6-UNIT-004: toggleCanvas alternates state', () => {
      const store = useCanvasStore.getState()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(false)

      store.toggleCanvas()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(true)

      store.toggleCanvas()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(false)
    })

    test('multiple rapid toggles work correctly', () => {
      const store = useCanvasStore.getState()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(false)

      // Toggle 5 times: false -> true -> false -> true -> false -> true
      for (let i = 0; i < 5; i++) {
        store.toggleCanvas()
      }
      expect(useCanvasStore.getState().isCanvasOpen).toBe(true)
    })

    test('openCanvas is idempotent', () => {
      const store = useCanvasStore.getState()
      store.openCanvas()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(true)

      store.openCanvas()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(true)
    })

    test('closeCanvas is idempotent', () => {
      const store = useCanvasStore.getState()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(false)

      store.closeCanvas()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(false)
    })
  })

  // ── File + mode tracking (Story 7.1) ────────────────────────────

  describe('openFile (Story 7.1)', () => {
    test('7.1-UNIT-001: openFile sets mode, activeFile, and opens canvas', () => {
      useCanvasStore.getState().openFile('/Users/example/Orion/projects/demo/notes.md', 'document')

      const state = useCanvasStore.getState()
      expect(state.isCanvasOpen).toBe(true)
      expect(state.mode).toBe('document')
      expect(state.activeFile).toEqual({
        filePath: '/Users/example/Orion/projects/demo/notes.md',
        fileName: 'notes.md',
        extension: 'md',
      })
      expect(state.isDirty).toBe(false)
      expect(state.lastSaved).toBeNull()
      expect(state.editorContent).toBeNull()
    })

    test('7.1-UNIT-002: openFile extracts extension correctly', () => {
      useCanvasStore.getState().openFile('/path/to/README.HTML', 'document')
      expect(useCanvasStore.getState().activeFile?.extension).toBe('html')
    })

    test('7.1-UNIT-003: openFile handles files without extension', () => {
      useCanvasStore.getState().openFile('/path/to/Makefile', 'plaintext')
      expect(useCanvasStore.getState().activeFile?.extension).toBe('')
      expect(useCanvasStore.getState().activeFile?.fileName).toBe('Makefile')
    })

    test('7.1-UNIT-004: openFile resets dirty state from previous file', () => {
      useCanvasStore.getState().openFile('/path/to/old.md', 'document')
      useCanvasStore.getState().setDirty(true)
      useCanvasStore.getState().setEditorContent({ type: 'doc', content: [] })
      expect(useCanvasStore.getState().isDirty).toBe(true)

      useCanvasStore.getState().openFile('/path/to/new.txt', 'plaintext')
      const state = useCanvasStore.getState()
      expect(state.isDirty).toBe(false)
      expect(state.editorContent).toBeNull()
      expect(state.mode).toBe('plaintext')
      expect(state.activeFile?.fileName).toBe('new.txt')
    })

    test('7.1-UNIT-005: openFile handles dotfiles correctly', () => {
      useCanvasStore.getState().openFile('/path/to/.env', 'plaintext')
      expect(useCanvasStore.getState().activeFile?.fileName).toBe('.env')
      // Dotfiles with no secondary extension return '' (dot at index 0 is not > 0)
      expect(useCanvasStore.getState().activeFile?.extension).toBe('')
    })

    test('T2-MEDIA-001: image files open as artifact tabs with file identity', () => {
      useCanvasStore.getState().openFile('/path/to/screenshot.png', 'fallback')

      const state = useCanvasStore.getState()
      expect(state.isCanvasOpen).toBe(true)
      expect(state.mode).toBe('image')
      expect(state.activeFile).toEqual({
        filePath: '/path/to/screenshot.png',
        fileName: 'screenshot.png',
        extension: 'png',
      })
      expect(state.activeTabId).toBeTruthy()
      expect(state.openTabs).toHaveLength(1)
      expect(state.openTabs[0]).toMatchObject({
        filePath: '/path/to/screenshot.png',
        fileName: 'screenshot.png',
        extension: 'png',
        mode: 'image',
      })
    })

    test('T2-MEDIA-002: video and audio files keep stable tab modes', () => {
      useCanvasStore.getState().openFile('/path/to/clip.mp4', 'fallback')
      useCanvasStore.getState().openFile('/path/to/song.mp3', 'fallback')

      const state = useCanvasStore.getState()
      expect(state.mode).toBe('audio')
      expect(state.activeFile?.filePath).toBe('/path/to/song.mp3')
      expect(state.openTabs.map((tab) => [tab.fileName, tab.mode])).toEqual([
        ['clip.mp4', 'video'],
        ['song.mp3', 'audio'],
      ])
    })
  })

  describe('closeFile (Story 7.1)', () => {
    test('7.1-UNIT-006: closeFile resets all state', () => {
      useCanvasStore.getState().openFile('/path/notes.md', 'document')
      useCanvasStore.getState().setDirty(true)
      useCanvasStore.getState().setEditorContent({ type: 'doc' })

      useCanvasStore.getState().closeFile()

      const state = useCanvasStore.getState()
      expect(state.isCanvasOpen).toBe(false)
      expect(state.mode).toBeNull()
      expect(state.activeFile).toBeNull()
      expect(state.isDirty).toBe(false)
      expect(state.lastSaved).toBeNull()
      expect(state.editorContent).toBeNull()
    })
  })

  describe('dirty state + auto-save (Story 7.1)', () => {
    test('7.1-UNIT-007: setDirty toggles isDirty', () => {
      useCanvasStore.getState().setDirty(true)
      expect(useCanvasStore.getState().isDirty).toBe(true)

      useCanvasStore.getState().setDirty(false)
      expect(useCanvasStore.getState().isDirty).toBe(false)
    })

    test('7.1-UNIT-008: markSaved clears dirty and sets timestamp', () => {
      useCanvasStore.getState().setDirty(true)
      useCanvasStore.getState().markSaved()

      const state = useCanvasStore.getState()
      expect(state.isDirty).toBe(false)
      expect(state.lastSaved).toBeTruthy()
      expect(new Date(state.lastSaved!).getTime()).not.toBeNaN()
    })

    test('7.1-UNIT-009: setEditorContent stores content', () => {
      const content = { type: 'doc', content: [{ type: 'paragraph' }] }
      useCanvasStore.getState().setEditorContent(content)
      expect(useCanvasStore.getState().editorContent).toEqual(content)
    })
  })

  describe('initial state (Story 7.1)', () => {
    test('7.1-UNIT-010: new state fields have correct defaults', () => {
      const state = useCanvasStore.getState()
      expect(state.mode).toBeNull()
      expect(state.activeFile).toBeNull()
      expect(state.isDirty).toBe(false)
      expect(state.lastSaved).toBeNull()
      expect(state.editorContent).toBeNull()
    })
  })

  // ── Fullscreen (Resizable Canvas) ────────────────────────────────

  describe('fullscreen (Resizable Canvas)', () => {
    test('isCanvasFullscreen defaults to false', () => {
      expect(useCanvasStore.getState().isCanvasFullscreen).toBe(false)
    })

    test('toggleCanvasFullscreen toggles state', () => {
      useCanvasStore.getState().toggleCanvasFullscreen()
      expect(useCanvasStore.getState().isCanvasFullscreen).toBe(true)

      useCanvasStore.getState().toggleCanvasFullscreen()
      expect(useCanvasStore.getState().isCanvasFullscreen).toBe(false)
    })

    test('closeCanvas resets isCanvasFullscreen (TIGER-3)', () => {
      useCanvasStore.setState({ isCanvasOpen: true, isCanvasFullscreen: true })
      useCanvasStore.getState().closeCanvas()

      const state = useCanvasStore.getState()
      expect(state.isCanvasOpen).toBe(false)
      expect(state.isCanvasFullscreen).toBe(false)
    })

    test('closeFile resets isCanvasFullscreen (TIGER-3)', () => {
      useCanvasStore.getState().openFile('/path/notes.md', 'document')
      useCanvasStore.setState({ isCanvasFullscreen: true })

      useCanvasStore.getState().closeFile()

      const state = useCanvasStore.getState()
      expect(state.isCanvasOpen).toBe(false)
      expect(state.isCanvasFullscreen).toBe(false)
    })
  })

  // ── setPendingSetContent validation (Story 0.1) ─────────────────

  describe('setPendingSetContent validation (Story 0.1)', () => {
    test('0.1-UNIT-007: setPendingSetContent strips invalid format', () => {
      useCanvasStore.getState().setPendingSetContent('content', 'yaml')

      const pending = useCanvasStore.getState().pendingSetContent
      expect(pending).toEqual({ content: 'content', format: undefined })
    })

    test('0.1-UNIT-008: setPendingSetContent preserves valid format', () => {
      useCanvasStore.getState().setPendingSetContent('content', 'markdown')

      const pending = useCanvasStore.getState().pendingSetContent
      expect(pending).toEqual({ content: 'content', format: 'markdown' })
    })
  })

  // ── Multi-file tabs (Story 3.5) ─────────────────────────────────

  describe('multi-file tabs (Story 3.5)', () => {
    test('3.5-UNIT-001: initial state has empty openTabs and null activeTabId', () => {
      const state = useCanvasStore.getState()
      expect(state.openTabs).toEqual([])
      expect(state.activeTabId).toBeNull()
    })

    test('3.5-UNIT-002: openFile adds a tab to openTabs and sets it active', () => {
      useCanvasStore.getState().openFile('/path/to/file.md', 'document')

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(1)
      expect(state.openTabs[0].filePath).toBe('/path/to/file.md')
      expect(state.openTabs[0].fileName).toBe('file.md')
      expect(state.openTabs[0].extension).toBe('md')
      expect(state.openTabs[0].mode).toBe('document')
      expect(state.activeTabId).toBe(state.openTabs[0].id)
      // backward compat: activeFile still set
      expect(state.activeFile).not.toBeNull()
      expect(state.activeFile?.filePath).toBe('/path/to/file.md')
    })

    test('3.5-UNIT-003: opening the same file twice switches to existing tab (no duplicate)', () => {
      useCanvasStore.getState().openFile('/path/to/file.md', 'document')
      useCanvasStore.getState().openFile('/path/to/file.md', 'document')

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(1)
    })

    test('3.5-UNIT-004: opening different files creates multiple tabs', () => {
      useCanvasStore.getState().openFile('/path/to/file1.md', 'document')
      useCanvasStore.getState().openFile('/path/to/file2.py', 'code')
      useCanvasStore.getState().openFile('/path/to/file3.rs', 'code')

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(3)
      // activeTabId is the last opened file's tab
      const lastTab = state.openTabs.find((t) => t.filePath === '/path/to/file3.rs')
      expect(state.activeTabId).toBe(lastTab!.id)
    })

    test('3.5-UNIT-005: max 5 tabs enforced -- oldest non-dirty tab evicted on 6th open', () => {
      // Open 5 files (all non-dirty)
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      useCanvasStore.getState().openFile('/path/to/b.md', 'document')
      useCanvasStore.getState().openFile('/path/to/c.md', 'document')
      useCanvasStore.getState().openFile('/path/to/d.md', 'document')
      useCanvasStore.getState().openFile('/path/to/e.md', 'document')
      expect(useCanvasStore.getState().openTabs).toHaveLength(5)

      // Open 6th file
      useCanvasStore.getState().openFile('/path/to/f.md', 'document')

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(5)
      // The first opened file (a.md) was evicted
      const filePaths = state.openTabs.map((t) => t.filePath)
      expect(filePaths).not.toContain('/path/to/a.md')
      expect(filePaths).toContain('/path/to/f.md')
      // The 6th file is active
      const activeTab = state.openTabs.find((t) => t.id === state.activeTabId)
      expect(activeTab?.filePath).toBe('/path/to/f.md')
    })

    test('3.5-UNIT-006: dirty tabs are not evicted -- oldest non-dirty tab evicted instead', () => {
      // Open 5 files
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const firstTabId = useCanvasStore.getState().openTabs[0].id
      useCanvasStore.getState().openFile('/path/to/b.md', 'document')
      const secondTabId = useCanvasStore.getState().openTabs.find((t) => t.filePath === '/path/to/b.md')!.id
      useCanvasStore.getState().openFile('/path/to/c.md', 'document')
      useCanvasStore.getState().openFile('/path/to/d.md', 'document')
      useCanvasStore.getState().openFile('/path/to/e.md', 'document')

      // Mark first two tabs as dirty
      useCanvasStore.getState().setTabDirty(firstTabId, true)
      useCanvasStore.getState().setTabDirty(secondTabId, true)

      // Open 6th file
      useCanvasStore.getState().openFile('/path/to/f.md', 'document')

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(5)
      // First 2 (dirty) tabs still present
      const filePaths = state.openTabs.map((t) => t.filePath)
      expect(filePaths).toContain('/path/to/a.md')
      expect(filePaths).toContain('/path/to/b.md')
      // 3rd tab (oldest non-dirty) was evicted
      expect(filePaths).not.toContain('/path/to/c.md')
    })

    test('3.5-UNIT-007: removeTab removes a specific tab by ID', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      useCanvasStore.getState().openFile('/path/to/b.md', 'document')
      useCanvasStore.getState().openFile('/path/to/c.md', 'document')

      const middleTabId = useCanvasStore.getState().openTabs.find((t) => t.filePath === '/path/to/b.md')!.id
      useCanvasStore.getState().removeTab(middleTabId)

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(2)
      const filePaths = state.openTabs.map((t) => t.filePath)
      expect(filePaths).not.toContain('/path/to/b.md')
    })

    test('3.5-UNIT-008: removeTab switches to adjacent tab when removing active tab', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      useCanvasStore.getState().openFile('/path/to/b.md', 'document')
      useCanvasStore.getState().openFile('/path/to/c.md', 'document')

      // Switch to 2nd tab to make it active
      const secondTabId = useCanvasStore.getState().openTabs.find((t) => t.filePath === '/path/to/b.md')!.id
      useCanvasStore.getState().switchTab(secondTabId)
      expect(useCanvasStore.getState().activeTabId).toBe(secondTabId)

      // Remove the active (2nd) tab
      useCanvasStore.getState().removeTab(secondTabId)

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(2)
      // Should switch to an adjacent tab, not be null
      expect(state.activeTabId).not.toBeNull()
    })

    test('3.5-UNIT-009: removeTab sets null when last tab is removed', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const tabId = useCanvasStore.getState().openTabs[0].id

      useCanvasStore.getState().removeTab(tabId)

      const state = useCanvasStore.getState()
      expect(state.openTabs).toEqual([])
      expect(state.activeTabId).toBeNull()
      expect(state.isCanvasOpen).toBe(false)
    })

    test('3.5-UNIT-010: switchTab changes active tab and updates activeFile', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      useCanvasStore.getState().openFile('/path/to/b.py', 'code')

      // Active is now b.py (last opened). Switch to a.md
      const firstTabId = useCanvasStore.getState().openTabs.find((t) => t.filePath === '/path/to/a.md')!.id
      const secondTabId = useCanvasStore.getState().openTabs.find((t) => t.filePath === '/path/to/b.py')!.id

      // Verify active is the 2nd (last opened)
      expect(useCanvasStore.getState().activeTabId).toBe(secondTabId)

      // Switch to 1st tab
      useCanvasStore.getState().switchTab(firstTabId)

      const state = useCanvasStore.getState()
      expect(state.activeTabId).toBe(firstTabId)
      expect(state.activeFile?.filePath).toBe('/path/to/a.md')
      expect(state.mode).toBe('document')
    })

    test('3.5-UNIT-011: setTabDirty updates isDirty on a specific tab', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      const tabId = useCanvasStore.getState().openTabs[0].id

      useCanvasStore.getState().setTabDirty(tabId, true)

      const tab = useCanvasStore.getState().openTabs.find((t) => t.id === tabId)
      expect(tab?.isDirty).toBe(true)
    })

    test('3.5-UNIT-012: closeFile removes active tab (backward compat)', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      useCanvasStore.getState().openFile('/path/to/b.md', 'document')

      // Active is b.md (last opened)
      const activeTabId = useCanvasStore.getState().activeTabId
      const bTab = useCanvasStore.getState().openTabs.find((t) => t.filePath === '/path/to/b.md')
      expect(activeTabId).toBe(bTab!.id)

      // closeFile should remove the active tab
      useCanvasStore.getState().closeFile()

      const state = useCanvasStore.getState()
      const filePaths = state.openTabs.map((t) => t.filePath)
      expect(filePaths).not.toContain('/path/to/b.md')
      // Switches to remaining tab
      expect(state.openTabs).toHaveLength(1)
      expect(state.activeTabId).toBe(state.openTabs[0].id)
    })
  })
})
