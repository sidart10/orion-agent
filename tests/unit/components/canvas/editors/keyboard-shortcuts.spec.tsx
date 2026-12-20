/**
 * Canvas Keyboard Shortcuts Tests
 * Story 1.9: Cmd+S (save), Cmd+W (close), Escape (close when not in editor focus)
 *
 * Tests keyboard shortcuts at the CanvasPanel level since save/close are CanvasPanel concerns.
 * Wave 3 RED tests: will fail until shortcuts are implemented.
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { useCanvasStore } from '@/stores/canvasStore'

// Mock Tauri filesystem
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  stat: vi.fn().mockResolvedValue({ size: 100 }),
}))

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import { CanvasPanel } from '@/components/canvas/CanvasPanel'

const mockReadTextFile = vi.mocked(readTextFile)
const mockWriteTextFile = vi.mocked(writeTextFile)

function resetStore() {
  useCanvasStore.getState().editorRef.current = null
  useCanvasStore.setState({
    isCanvasOpen: true,
    mode: 'document',
    activeFile: null,
    isDirty: false,
    lastSaved: null,
    editorContent: null,
    pendingSetContent: null,
  })
}

function openTestFile() {
  useCanvasStore.setState({
    isCanvasOpen: true,
    mode: 'document',
    activeFile: {
      filePath: '/test/doc.md',
      fileName: 'doc.md',
      extension: 'md',
    },
  })
  mockReadTextFile.mockResolvedValue('# Test Content')
}

describe('Story 1.9: Keyboard Shortcuts', () => {
  beforeEach(() => {
    resetStore()
    vi.clearAllMocks()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mockWriteTextFile.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('1.9-UNIT-001: Cmd+S triggers save when canvas is open with dirty content', async () => {
    openTestFile()
    const onClose = vi.fn()
    render(<CanvasPanel onClose={onClose} />)

    // Wait for editor to load
    await waitFor(() => {
      expect(screen.getByTestId('canvas-panel')).toBeInTheDocument()
    })

    // Make content dirty by setting store state
    useCanvasStore.getState().setDirty(true)

    // Dispatch Cmd+S
    fireEvent.keyDown(document, { key: 's', metaKey: true })

    // writeTextFile should be called (save triggered)
    await waitFor(() => {
      // Either writeTextFile was called directly or handleManualSave was invoked
      // The key assertion: the shortcut handler fires
      expect(mockWriteTextFile).toHaveBeenCalled()
    }, { timeout: 3000 })
  })

  test('1.9-UNIT-002: Cmd+S prevents default browser behavior', async () => {
    openTestFile()
    render(<CanvasPanel onClose={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-panel')).toBeInTheDocument()
    })

    // Create event and check preventDefault
    const event = new KeyboardEvent('keydown', {
      key: 's',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault')

    document.dispatchEvent(event)

    expect(preventDefaultSpy).toHaveBeenCalled()
  })

  test('1.9-UNIT-003: Cmd+W triggers onClose callback', async () => {
    openTestFile()
    const onClose = vi.fn()
    render(<CanvasPanel onClose={onClose} />)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-panel')).toBeInTheDocument()
    })

    // Dispatch Cmd+W
    fireEvent.keyDown(document, { key: 'w', metaKey: true })

    expect(onClose).toHaveBeenCalled()
  })

  test('1.9-UNIT-004: Escape triggers onClose when editor is not focused', async () => {
    openTestFile()
    const onClose = vi.fn()
    render(<CanvasPanel onClose={onClose} />)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-panel')).toBeInTheDocument()
    })

    // Ensure focus is NOT inside the ProseMirror editor
    // Focus on the panel container instead
    const panel = screen.getByTestId('canvas-panel')
    panel.focus()

    // Dispatch Escape
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(onClose).toHaveBeenCalled()
  })

  test('1.9-UNIT-005: Escape does NOT close canvas when editor is focused', async () => {
    openTestFile()
    const onClose = vi.fn()
    render(<CanvasPanel onClose={onClose} />)

    // Wait for TiptapEditor to mount
    await waitFor(() => {
      expect(screen.getByTestId('tiptap-editor')).toBeInTheDocument()
    }, { timeout: 5000 })

    // Wait for ProseMirror to render inside the editor
    await waitFor(() => {
      const pm = document.querySelector('.ProseMirror')
      expect(pm).toBeTruthy()
    }, { timeout: 5000 })

    // Focus inside the ProseMirror editor.
    // JSDOM may not reliably set document.activeElement on contenteditable divs,
    // so we insert a focusable child element and focus that instead.
    const proseMirror = document.querySelector('.ProseMirror')!
    const focusTarget = document.createElement('input')
    focusTarget.style.opacity = '0'
    focusTarget.style.position = 'absolute'
    proseMirror.appendChild(focusTarget)
    focusTarget.focus()

    // Verify focus is actually inside ProseMirror (the condition the production code checks)
    expect(proseMirror.contains(document.activeElement)).toBe(true)

    // Dispatch Escape
    fireEvent.keyDown(document, { key: 'Escape' })

    // onClose should NOT have been called since focus is inside editor
    expect(onClose).not.toHaveBeenCalled()
  })

  test('1.9-UNIT-006: keyboard shortcuts are cleaned up on unmount', async () => {
    openTestFile()
    const onClose = vi.fn()
    const { unmount } = render(<CanvasPanel onClose={onClose} />)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-panel')).toBeInTheDocument()
    })

    // Unmount
    unmount()

    // After unmount, Cmd+W should NOT trigger onClose
    fireEvent.keyDown(document, { key: 'w', metaKey: true })
    expect(onClose).not.toHaveBeenCalled()
  })

  test('1.9-UNIT-007: Cmd+S is a no-op when no file is open', async () => {
    // Do NOT open a file
    useCanvasStore.setState({ activeFile: null })
    render(<CanvasPanel onClose={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByTestId('canvas-panel')).toBeInTheDocument()
    })

    // Dispatch Cmd+S — should not crash
    expect(() => {
      fireEvent.keyDown(document, { key: 's', metaKey: true })
    }).not.toThrow()

    // No save should have been triggered (no file to save)
    expect(mockWriteTextFile).not.toHaveBeenCalled()
  })
})
