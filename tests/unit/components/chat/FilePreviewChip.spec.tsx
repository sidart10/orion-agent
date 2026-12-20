/// <reference types="vitest/config" />
/**
 * FilePreviewChip Component Tests (RED Phase)
 * Epic: File Upload — Phase 5: UI Components
 *
 * Test IDs: FPC-001 through FPC-041
 *
 * These tests define the contract for FilePreviewChip before implementation.
 * All tests should FAIL until src/components/chat/FilePreviewChip.tsx is created.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FilePreviewChip } from '@/components/chat/FilePreviewChip'
import type { Attachment } from '@/stores/attachmentStore'

// =============================================================================
// Helpers
// =============================================================================

function createMockAttachment(
  type: 'image' | 'document',
  filename: string,
  overrides?: Partial<Attachment>
): Attachment {
  return {
    id: 'att_test_1',
    type,
    filename,
    mimeType: type === 'image' ? 'image/jpeg' : 'application/pdf',
    size: 1024,
    status: 'ready',
    thumbnailUrl:
      type === 'image' ? 'blob:http://localhost/test-thumb' : undefined,
    ...overrides,
  }
}

// =============================================================================
// Tests
// =============================================================================

describe('FilePreviewChip Component', () => {
  const defaultOnRemove = vi.fn()

  describe('Image Attachments', () => {
    it('FPC-001: shows image thumbnail with role="img" and correct src', () => {
      const attachment = createMockAttachment('image', 'photo.jpg')
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      const thumbnail = screen.getByRole('img')
      expect(thumbnail).toBeInTheDocument()
      expect(thumbnail).toHaveAttribute(
        'src',
        'blob:http://localhost/test-thumb'
      )
    })

    it('FPC-002: shows filename', () => {
      const attachment = createMockAttachment('image', 'vacation-photo.jpg')
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      expect(screen.getByText('vacation-photo.jpg')).toBeInTheDocument()
    })

    it('FPC-003: truncates long filenames with truncate class', () => {
      const longName =
        'this-is-an-extremely-long-filename-that-should-be-truncated-in-the-ui.jpg'
      const attachment = createMockAttachment('image', longName)
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      const filenameEl = screen.getByTestId('filename')
      expect(filenameEl).toHaveClass('truncate')
      expect(filenameEl).toHaveTextContent(longName)
    })
  })

  describe('Document Attachments', () => {
    it('FPC-010: shows PDF icon for document type', () => {
      const attachment = createMockAttachment('document', 'report.pdf')
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      const pdfIcon = screen.getByTestId('pdf-icon')
      expect(pdfIcon).toBeInTheDocument()
    })

    // FPC-011: SKIPPED — pageCount is not on the Attachment type
    it.skip('FPC-011: shows page count badge', () => {
      // This test is skipped because Attachment does not have a pageCount field.
      // If pageCount is added in the future, unskip and implement.
    })
  })

  describe('Remove Action', () => {
    it('FPC-020: shows remove button with aria-label="Remove attachment"', () => {
      const attachment = createMockAttachment('image', 'photo.jpg')
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      const removeButton = screen.getByRole('button', {
        name: 'Remove attachment',
      })
      expect(removeButton).toBeInTheDocument()
    })

    it('FPC-021: calls onRemove with attachment ID on click', async () => {
      const user = userEvent.setup()
      const onRemove = vi.fn()
      const attachment = createMockAttachment('image', 'photo.jpg', {
        id: 'att_xyz_789',
      })
      render(<FilePreviewChip attachment={attachment} onRemove={onRemove} />)

      const removeButton = screen.getByRole('button', {
        name: 'Remove attachment',
      })
      await user.click(removeButton)

      expect(onRemove).toHaveBeenCalledTimes(1)
      expect(onRemove).toHaveBeenCalledWith('att_xyz_789')
    })
  })

  describe('Loading State', () => {
    it('FPC-030: shows loading spinner when status is encoding', () => {
      const attachment = createMockAttachment('image', 'photo.jpg', {
        status: 'encoding',
      })
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      const spinner = screen.getByTestId('loading-spinner')
      expect(spinner).toBeInTheDocument()
    })
  })

  describe('Error State', () => {
    it('FPC-040: shows error styling when status is error', () => {
      const attachment = createMockAttachment('image', 'photo.jpg', {
        status: 'error',
        error: 'File too large',
      })
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      const chip = screen.getByTestId('file-preview-chip')
      expect(chip).toHaveClass('border-orion-error')
    })

    it('FPC-041: shows error message text when status is error', () => {
      const attachment = createMockAttachment('image', 'photo.jpg', {
        status: 'error',
        error: 'File too large',
      })
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      expect(screen.getByText('File too large')).toBeInTheDocument()
    })
  })

  describe('Compressed note (AI-WITH-YOU seam)', () => {
    it('FPC-050: shows "compressed to fit" note when attachment.compressed is true', () => {
      const attachment = createMockAttachment('image', 'huge.jpg', {
        status: 'ready',
        compressed: true,
        originalSize: 6 * 1024 * 1024,
        compressedSize: 2 * 1024 * 1024,
      })
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      const note = screen.getByTestId('compressed-note')
      expect(note).toBeInTheDocument()
      expect(note).toHaveTextContent(/compressed to fit/i)
    })

    it('FPC-051: does NOT show the compressed note for a normal ready image', () => {
      const attachment = createMockAttachment('image', 'photo.jpg', {
        status: 'ready',
      })
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      expect(screen.queryByTestId('compressed-note')).not.toBeInTheDocument()
    })
  })

  describe('Combined Scenarios', () => {
    it('does not show spinner when status is ready', () => {
      const attachment = createMockAttachment('image', 'photo.jpg', {
        status: 'ready',
      })
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      expect(screen.queryByTestId('loading-spinner')).not.toBeInTheDocument()
    })

    it('does not show error styling when status is ready', () => {
      const attachment = createMockAttachment('document', 'report.pdf', {
        status: 'ready',
      })
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      const chip = screen.getByTestId('file-preview-chip')
      expect(chip).not.toHaveClass('border-orion-error')
    })

    it('shows PDF icon and not img for document attachments', () => {
      const attachment = createMockAttachment('document', 'report.pdf')
      render(
        <FilePreviewChip attachment={attachment} onRemove={defaultOnRemove} />
      )

      expect(screen.getByTestId('pdf-icon')).toBeInTheDocument()
      expect(screen.queryByRole('img')).not.toBeInTheDocument()
    })
  })
})
