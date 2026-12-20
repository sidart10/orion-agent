import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore, BUFFER_PREFIX, isBufferPath } from '@/stores/canvasStore'

describe('canvasStore — buffer mode', () => {
  beforeEach(() => {
    // Reset store to defaults before each test
    useCanvasStore.setState({
      isCanvasOpen: false,
      mode: null,
      activeFile: null,
      isDirty: false,
      lastSaved: null,
      editorContent: null,
      pendingSetContent: null,
      openTabs: [],
      activeTabId: null,
      isCanvasFullscreen: false,
      workbookData: null,
    })
  })

  describe('isBufferPath', () => {
    it('returns true for buffer:// paths', () => {
      expect(isBufferPath('buffer://abc-123')).toBe(true)
      expect(isBufferPath('buffer://untitled-1')).toBe(true)
      expect(isBufferPath(`${BUFFER_PREFIX}test`)).toBe(true)
    })

    it('returns false for regular file paths', () => {
      expect(isBufferPath('/Users/example/file.md')).toBe(false)
      expect(isBufferPath('/tmp/scratch.md')).toBe(false)
      expect(isBufferPath('relative/path.txt')).toBe(false)
    })

    it('returns false for empty string', () => {
      expect(isBufferPath('')).toBe(false)
    })
  })

  describe('openBuffer', () => {
    it('opens canvas in document mode with default title', () => {
      useCanvasStore.getState().openBuffer('document')

      const state = useCanvasStore.getState()
      expect(state.isCanvasOpen).toBe(true)
      expect(state.mode).toBe('document')
      expect(state.activeFile).not.toBeNull()
      expect(state.activeFile!.fileName).toBe('Untitled')
      expect(state.activeFile!.extension).toBe('md')
      expect(state.activeFile!.filePath.startsWith(BUFFER_PREFIX)).toBe(true)
    })

    it('uses provided title', () => {
      useCanvasStore.getState().openBuffer('document', 'My Note')

      const state = useCanvasStore.getState()
      expect(state.activeFile!.fileName).toBe('My Note')
    })

    it('creates a tab with buffer filePath', () => {
      useCanvasStore.getState().openBuffer('document')

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(1)
      expect(state.openTabs[0].filePath.startsWith(BUFFER_PREFIX)).toBe(true)
      expect(state.openTabs[0].mode).toBe('document')
      expect(state.openTabs[0].isDirty).toBe(false)
    })

    it('creates unique tabs for multiple openBuffer calls', () => {
      const store = useCanvasStore.getState()
      store.openBuffer('document', 'Note 1')
      store.openBuffer('document', 'Note 2')

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(2)
      expect(state.openTabs[0].filePath).not.toBe(state.openTabs[1].filePath)
    })

    it('evicts non-dirty tabs when exceeding max', () => {
      const store = useCanvasStore.getState()
      // Open 5 tabs (MAX_TABS = 5)
      for (let i = 0; i < 5; i++) {
        store.openBuffer('document', `Note ${i}`)
      }
      expect(useCanvasStore.getState().openTabs).toHaveLength(5)

      // Open a 6th — should evict oldest non-dirty
      store.openBuffer('document', 'Note 5')
      expect(useCanvasStore.getState().openTabs).toHaveLength(5)
    })

    it('clears pendingSetContent when opening buffer', () => {
      useCanvasStore.getState().setPendingSetContent('old content', 'text')
      expect(useCanvasStore.getState().pendingSetContent).not.toBeNull()

      useCanvasStore.getState().openBuffer('document')
      expect(useCanvasStore.getState().pendingSetContent).toBeNull()
    })

    it('closeFile works on buffer tabs', () => {
      useCanvasStore.getState().openBuffer('document', 'Test Buffer')
      expect(useCanvasStore.getState().isCanvasOpen).toBe(true)

      useCanvasStore.getState().closeFile()
      expect(useCanvasStore.getState().isCanvasOpen).toBe(false)
      expect(useCanvasStore.getState().openTabs).toHaveLength(0)
    })
  })

  describe('BUFFER_PREFIX constant', () => {
    it('equals buffer://', () => {
      expect(BUFFER_PREFIX).toBe('buffer://')
    })
  })
})
