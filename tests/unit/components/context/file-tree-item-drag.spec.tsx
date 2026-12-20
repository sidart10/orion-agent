/**
 * FileTreeItem Drag Source Tests
 * Wave 4 RED: Drag-and-Drop
 *
 * Test IDs: 3.6-UNIT-001 through 3.6-UNIT-004
 *
 * Tests that FileTreeItem supports HTML5 drag for file entries.
 * These tests will FAIL until Phase 3 implementation adds:
 *   - `draggable={!entry.isDirectory}` on the button
 *   - `onDragStart` handler setting `application/x-orion-file` data
 *   - `basePath` prop for constructing full file paths
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FileTreeItem } from '@/components/context/FileTreeItem'
import type { DirEntry } from '@tauri-apps/plugin-fs'

// =============================================================================
// Mocks
// =============================================================================

vi.mock('@tauri-apps/plugin-fs', () => ({
  stat: vi.fn(),
}))

// =============================================================================
// Helpers
// =============================================================================

function createFileEntry(name: string): DirEntry {
  return { name, isDirectory: false, isFile: true, isSymlink: false }
}

function createDirEntry(name: string): DirEntry {
  return { name, isDirectory: true, isFile: false, isSymlink: false }
}

// =============================================================================
// Test Suite: FileTreeItem Drag Source
// =============================================================================

describe('FileTreeItem Drag Source', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('3.6-UNIT-001: FileTreeItem for files has draggable attribute', () => {
    render(
      <FileTreeItem
        entry={createFileEntry('script.py')}
        basePath="/Users/example/Orion/project"
      />
    )

    const button = screen.getByRole('treeitem')
    expect(button.getAttribute('draggable')).toBe('true')
  })

  test('3.6-UNIT-002: FileTreeItem for directories is NOT draggable', () => {
    render(
      <FileTreeItem
        entry={createDirEntry('src')}
        basePath="/Users/example/Orion/project"
      />
    )

    const button = screen.getByRole('treeitem')
    // Directories should either have draggable="false" or no draggable attribute
    const draggable = button.getAttribute('draggable')
    expect(draggable).not.toBe('true')
  })

  test('3.6-UNIT-003: drag start sets correct data format and payload', () => {
    render(
      <FileTreeItem
        entry={createFileEntry('script.py')}
        basePath="/Users/example/Orion/project"
      />
    )

    const button = screen.getByRole('treeitem')

    const mockSetData = vi.fn()
    const mockDataTransfer = { setData: mockSetData, effectAllowed: '' }

    fireEvent.dragStart(button, { dataTransfer: mockDataTransfer })

    // Should set the custom Orion file MIME type
    expect(mockSetData).toHaveBeenCalledWith(
      'application/x-orion-file',
      expect.any(String)
    )

    // Parse the JSON payload and verify its structure
    const jsonPayload = mockSetData.mock.calls[0][1]
    const payload = JSON.parse(jsonPayload)

    expect(payload).toEqual({
      path: '/Users/example/Orion/project/script.py',
      name: 'script.py',
      isDirectory: false,
    })
  })

  test('3.6-UNIT-004: drag start sets effectAllowed to copy', () => {
    render(
      <FileTreeItem
        entry={createFileEntry('script.py')}
        basePath="/Users/example/Orion/project"
      />
    )

    const button = screen.getByRole('treeitem')

    const mockSetData = vi.fn()
    const mockDataTransfer = { setData: mockSetData, effectAllowed: '' }

    fireEvent.dragStart(button, { dataTransfer: mockDataTransfer })

    expect(mockDataTransfer.effectAllowed).toBe('copy')
  })
})
