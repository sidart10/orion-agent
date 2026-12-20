/// <reference types="vitest/config" />
/**
 * DragDropZone Component Tests (RED Phase)
 * Epic: File Upload — Phase 5: UI Components
 *
 * Test IDs: DDZ-001 through DDZ-030
 *
 * These tests define the contract for DragDropZone before implementation.
 * All tests should FAIL until src/components/chat/DragDropZone.tsx is created.
 *
 * NOTE: Uses fireEvent (not userEvent) for all drag events, because userEvent
 * does not support drag-and-drop DataTransfer simulation.
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { DragDropZone } from '@/components/chat/DragDropZone'

// =============================================================================
// Helpers
// =============================================================================

function createDataTransfer(files: File[]) {
  return {
    files,
    items: files.map((f) => ({ kind: 'file' as const, type: f.type })),
    types: ['Files'],
  }
}

function createDataTransferWithType(type: string) {
  return {
    items: [{ kind: 'file' as const, type }],
    types: ['Files'],
  }
}

function createTestFile(
  name: string,
  type: string,
  content: string = 'test'
): File {
  return new File([content], name, { type })
}

// =============================================================================
// Tests
// =============================================================================

describe('DragDropZone Component', () => {
  const defaultProps = {
    onFilesDropped: vi.fn(),
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('Visibility', () => {
    it('DDZ-001: hidden by default (overlay not visible)', () => {
      render(<DragDropZone {...defaultProps} />)
      const zone = screen.getByTestId('drag-drop-zone')
      // Zone should exist in DOM but not be visible
      expect(zone).toBeInTheDocument()
      expect(zone).not.toBeVisible()
    })

    it('DDZ-002: visible on window dragenter', () => {
      render(<DragDropZone {...defaultProps} />)

      fireEvent.dragEnter(window, {
        dataTransfer: createDataTransferWithType('image/png'),
      })

      const zone = screen.getByTestId('drag-drop-zone')
      expect(zone).toBeVisible()
    })

    it('DDZ-003: hides on window dragleave', () => {
      render(<DragDropZone {...defaultProps} />)

      // Show the zone
      fireEvent.dragEnter(window, {
        dataTransfer: createDataTransferWithType('image/png'),
      })
      expect(screen.getByTestId('drag-drop-zone')).toBeVisible()

      // Hide the zone
      fireEvent.dragLeave(window, {
        dataTransfer: createDataTransferWithType('image/png'),
      })
      expect(screen.getByTestId('drag-drop-zone')).not.toBeVisible()
    })

    it('DDZ-004: does NOT show overlay for internal drags (non-Files type)', () => {
      render(<DragDropZone {...defaultProps} />)

      // Simulate internal FileTree drag (no 'Files' in types)
      fireEvent.dragEnter(window, {
        dataTransfer: {
          items: [{ kind: 'string' as const, type: 'application/x-orion-file' }],
          types: ['application/x-orion-file'],
        },
      })

      const zone = screen.getByTestId('drag-drop-zone')
      expect(zone).not.toBeVisible()
    })
  })

  describe('File Drop', () => {
    it('DDZ-010: calls onFilesDropped with valid files on drop', () => {
      const onFilesDropped = vi.fn()
      render(<DragDropZone onFilesDropped={onFilesDropped} />)

      const pngFile = createTestFile('photo.png', 'image/png')
      const pdfFile = createTestFile('doc.pdf', 'application/pdf')

      // Show the zone first
      fireEvent.dragEnter(window, {
        dataTransfer: createDataTransfer([pngFile, pdfFile]),
      })

      const zone = screen.getByTestId('drag-drop-zone')

      fireEvent.drop(zone, {
        dataTransfer: createDataTransfer([pngFile, pdfFile]),
      })

      expect(onFilesDropped).toHaveBeenCalledTimes(1)
      expect(onFilesDropped).toHaveBeenCalledWith([pngFile, pdfFile])
    })

    it('DDZ-011: filters unsupported files (only passes supported types)', () => {
      const onFilesDropped = vi.fn()
      render(<DragDropZone onFilesDropped={onFilesDropped} />)

      const validPng = createTestFile('photo.png', 'image/png')
      const validJpeg = createTestFile('photo.jpg', 'image/jpeg')
      const validGif = createTestFile('anim.gif', 'image/gif')
      const validWebp = createTestFile('photo.webp', 'image/webp')
      const validPdf = createTestFile('doc.pdf', 'application/pdf')
      const invalidZip = createTestFile('archive.zip', 'application/zip')
      const invalidTxt = createTestFile('notes.txt', 'text/plain')
      const invalidMp4 = createTestFile('video.mp4', 'video/mp4')

      const allFiles = [
        validPng,
        validJpeg,
        validGif,
        validWebp,
        validPdf,
        invalidZip,
        invalidTxt,
        invalidMp4,
      ]

      // Show the zone first
      fireEvent.dragEnter(window, {
        dataTransfer: createDataTransfer(allFiles),
      })

      const zone = screen.getByTestId('drag-drop-zone')

      fireEvent.drop(zone, {
        dataTransfer: createDataTransfer(allFiles),
      })

      expect(onFilesDropped).toHaveBeenCalledTimes(1)
      const passedFiles = onFilesDropped.mock.calls[0][0] as File[]
      expect(passedFiles).toHaveLength(5)
      expect(passedFiles.map((f: File) => f.name)).toEqual([
        'photo.png',
        'photo.jpg',
        'anim.gif',
        'photo.webp',
        'doc.pdf',
      ])
    })
  })

  describe('Visual Feedback', () => {
    it('DDZ-020: shows valid state (border-orion-gold) for supported types on dragover', () => {
      render(<DragDropZone {...defaultProps} />)

      // Enter with a supported type
      fireEvent.dragEnter(window, {
        dataTransfer: createDataTransferWithType('image/png'),
      })

      const zone = screen.getByTestId('drag-drop-zone')

      fireEvent.dragOver(zone, {
        dataTransfer: createDataTransferWithType('image/png'),
      })

      expect(zone).toHaveClass('border-orion-gold')
    })

    it('DDZ-021: shows invalid state (border-orion-error) for unsupported types', () => {
      render(<DragDropZone {...defaultProps} />)

      // Enter with an unsupported type
      fireEvent.dragEnter(window, {
        dataTransfer: createDataTransferWithType('application/zip'),
      })

      const zone = screen.getByTestId('drag-drop-zone')

      fireEvent.dragOver(zone, {
        dataTransfer: createDataTransferWithType('application/zip'),
      })

      expect(zone).toHaveClass('border-orion-error')
    })
  })

  describe('Accessibility', () => {
    it('DDZ-030: has aria-dropeffect="copy" when visible', () => {
      render(<DragDropZone {...defaultProps} />)

      fireEvent.dragEnter(window, {
        dataTransfer: createDataTransferWithType('image/png'),
      })

      const zone = screen.getByTestId('drag-drop-zone')
      expect(zone).toHaveAttribute('aria-dropeffect', 'copy')
    })
  })

  describe('Children', () => {
    it('renders children content', () => {
      render(
        <DragDropZone {...defaultProps}>
          <div data-testid="child-content">Chat area</div>
        </DragDropZone>
      )
      expect(screen.getByTestId('child-content')).toBeInTheDocument()
    })

    it('lets the chat column shrink inside resizable splits', () => {
      render(
        <DragDropZone {...defaultProps}>
          <div data-testid="child-content">Chat area</div>
        </DragDropZone>
      )
      const shell = screen.getByTestId('child-content').parentElement
      expect(shell).toHaveClass('min-w-0')
      expect(shell).not.toHaveClass('min-w-[400px]')
    })
  })
})
