/**
 * Canvas Drop Zone Tests
 * Wave 4 RED: Drag-and-Drop
 *
 * Test IDs: 3.6-UNIT-005 through 3.6-UNIT-011
 *
 * Tests that the canvas drop zone accepts Orion file drops, provides visual
 * feedback during dragover, and opens files in the correct canvas mode.
 *
 * These tests will FAIL because `useCanvasDropZone` hook does not exist yet.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { useCanvasStore } from '@/stores/canvasStore'

// Import the drop zone hook — will fail since it doesn't exist yet
import { useCanvasDropZone } from '@/hooks/useCanvasDropZone'

// =============================================================================
// Test Wrapper
// =============================================================================

/**
 * Minimal component that uses the drop zone hook.
 * Exposes isDragOver state and the drop ref for testing.
 */
function DropZoneWrapper() {
  const { dropRef, isDragOver } = useCanvasDropZone()
  return (
    <div ref={dropRef} data-testid="drop-zone" data-dragover={isDragOver}>
      Drop files here
    </div>
  )
}

// =============================================================================
// Helpers
// =============================================================================

function createOrionDragEvent(type: string, filePath: string, fileName: string) {
  const data: Record<string, string> = {
    'application/x-orion-file': JSON.stringify({
      path: filePath,
      name: fileName,
      isDirectory: false,
    }),
  }
  return {
    dataTransfer: {
      getData: vi.fn((format: string) => data[format] ?? ''),
      setData: vi.fn(),
      types: ['application/x-orion-file'],
      dropEffect: 'none' as string,
      effectAllowed: 'copy' as string,
    },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  }
}

// =============================================================================
// Test Suite: Canvas Drop Zone
// =============================================================================

describe('Canvas Drop Zone', () => {
  beforeEach(() => {
    // Reset canvas store to clean initial state
    useCanvasStore.setState({
      isCanvasOpen: false,
      openTabs: [],
      activeTabId: null,
      mode: null,
      activeFile: null,
    })
  })

  test('3.6-UNIT-005: canvas drop zone accepts file drops and opens file', () => {
    render(<DropZoneWrapper />)

    const dropZone = screen.getByTestId('drop-zone')
    const event = createOrionDragEvent(
      'drop',
      '/path/to/script.py',
      'script.py'
    )

    fireEvent.drop(dropZone, event)

    const state = useCanvasStore.getState()
    expect(state.activeFile?.filePath).toBe('/path/to/script.py')
    expect(state.mode).toBe('code')
    expect(state.isCanvasOpen).toBe(true)
  })

  test('3.6-UNIT-006: canvas drop zone shows visual feedback on dragover', () => {
    render(<DropZoneWrapper />)

    const dropZone = screen.getByTestId('drop-zone')

    // Fire dragenter with orion-file type
    fireEvent.dragEnter(dropZone, {
      dataTransfer: {
        types: ['application/x-orion-file'],
        effectAllowed: 'copy',
      },
    })

    expect(dropZone.getAttribute('data-dragover')).toBe('true')
  })

  test('3.6-UNIT-007: visual feedback is removed on dragleave', () => {
    render(<DropZoneWrapper />)

    const dropZone = screen.getByTestId('drop-zone')

    // Activate drag state
    fireEvent.dragEnter(dropZone, {
      dataTransfer: {
        types: ['application/x-orion-file'],
        effectAllowed: 'copy',
      },
    })

    // Deactivate by leaving
    fireEvent.dragLeave(dropZone, {
      dataTransfer: {
        types: ['application/x-orion-file'],
      },
    })

    expect(dropZone.getAttribute('data-dragover')).toBe('false')
  })

  test('3.6-UNIT-008: drop zone ignores non-orion drag data', () => {
    render(<DropZoneWrapper />)

    const dropZone = screen.getByTestId('drop-zone')

    fireEvent.drop(dropZone, {
      dataTransfer: {
        getData: vi.fn(() => ''),
        types: ['text/plain'],
      },
      preventDefault: vi.fn(),
    })

    const state = useCanvasStore.getState()
    expect(state.activeFile).toBeNull()
    expect(state.isCanvasOpen).toBe(false)
  })

  test('3.6-UNIT-009: dragover event prevents default (enables drop)', () => {
    render(<DropZoneWrapper />)

    const dropZone = screen.getByTestId('drop-zone')

    const preventDefaultSpy = vi.fn()
    fireEvent.dragOver(dropZone, {
      preventDefault: preventDefaultSpy,
      dataTransfer: {
        types: ['application/x-orion-file'],
      },
    })

    // The hook must call preventDefault on dragover to allow the drop
    expect(preventDefaultSpy).toHaveBeenCalled()
  })

  test('3.6-UNIT-010: drop opens file with correct mode based on extension', () => {
    const { unmount } = render(<DropZoneWrapper />)
    const dropZone = screen.getByTestId('drop-zone')

    // Test .pdf -> 'pdf' mode
    fireEvent.drop(dropZone, createOrionDragEvent('drop', '/path/to/doc.pdf', 'doc.pdf'))
    expect(useCanvasStore.getState().mode).toBe('pdf')

    // Reset state for next drop
    useCanvasStore.setState({
      isCanvasOpen: false,
      openTabs: [],
      activeTabId: null,
      mode: null,
      activeFile: null,
    })

    // Test .py -> 'code' mode
    fireEvent.drop(dropZone, createOrionDragEvent('drop', '/path/to/main.py', 'main.py'))
    expect(useCanvasStore.getState().mode).toBe('code')

    // Reset state for next drop
    useCanvasStore.setState({
      isCanvasOpen: false,
      openTabs: [],
      activeTabId: null,
      mode: null,
      activeFile: null,
    })

    // Test .xyz -> 'fallback' mode (unknown extension)
    fireEvent.drop(dropZone, createOrionDragEvent('drop', '/path/to/file.xyz', 'file.xyz'))
    expect(useCanvasStore.getState().mode).toBe('fallback')

    unmount()
  })

  test('3.6-UNIT-011: drop on existing canvas (file already open) adds tab', () => {
    // Open a file first via the store
    useCanvasStore.getState().openFile('/path/a.md', 'document')

    // Verify initial state
    const initialState = useCanvasStore.getState()
    expect(initialState.openTabs).toHaveLength(1)
    expect(initialState.isCanvasOpen).toBe(true)

    render(<DropZoneWrapper />)
    const dropZone = screen.getByTestId('drop-zone')

    // Drop a different file
    fireEvent.drop(
      dropZone,
      createOrionDragEvent('drop', '/path/b.py', 'b.py')
    )

    const finalState = useCanvasStore.getState()
    expect(finalState.openTabs).toHaveLength(2)
    // The dropped file should be the active tab
    expect(finalState.activeFile?.filePath).toBe('/path/b.py')
  })
})
