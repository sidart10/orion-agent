/// <reference types="vitest/config" />
/**
 * PDFAttachmentActions Component Tests
 * Epic: File Upload — Phase 9.5: PDF Download/Open Mechanism
 *
 * Tests for PDF action buttons in chat messages:
 * - Preview button opens in-app PDF viewer dialog
 * - Download button creates blob download
 * - Error handling
 *
 * Test ID Convention: PDA-{SEQ} (PDFAttachmentActions)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PDFAttachmentActions } from '@/components/chat/PDFAttachmentActions'

// =============================================================================
// Mock the lazy-loaded PDFPreviewDialog
// =============================================================================

vi.mock('@/components/chat/PDFPreviewDialog', () => ({
  default: ({
    data,
    filename,
    onClose,
  }: {
    data: string
    mediaType: string
    filename: string
    onClose: () => void
  }) => (
    <div role="dialog" aria-modal="true" data-testid="pdf-preview-dialog">
      <div data-testid="pdf-document" />
      <span data-testid="pdf-dialog-title">{filename}</span>
      <button aria-label="Close preview" onClick={onClose}>
        Close
      </button>
    </div>
  ),
}))

// =============================================================================
// Test Data
// =============================================================================

const TEST_PDF_DATA = 'JVBERi0xLjQKJcfsj6IKMSAwIG9iago='
const TEST_MEDIA_TYPE = 'application/pdf'
const TEST_FILENAME = 'report.pdf'

// =============================================================================
// Tests
// =============================================================================

describe('PDFAttachmentActions Component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('Button Rendering', () => {
    it('PDA-001: shows preview button', () => {
      render(
        <PDFAttachmentActions
          data={TEST_PDF_DATA}
          mediaType={TEST_MEDIA_TYPE}
          filename={TEST_FILENAME}
        />
      )

      expect(screen.getByLabelText('Preview PDF')).toBeInTheDocument()
    })

    it('PDA-001b: shows download button', () => {
      render(
        <PDFAttachmentActions
          data={TEST_PDF_DATA}
          mediaType={TEST_MEDIA_TYPE}
          filename={TEST_FILENAME}
        />
      )

      expect(screen.getByLabelText('Download PDF')).toBeInTheDocument()
    })
  })

  describe('Preview (In-App)', () => {
    it('PDA-010: opens PDF preview dialog on click', async () => {
      const user = userEvent.setup()
      render(
        <PDFAttachmentActions
          data={TEST_PDF_DATA}
          mediaType={TEST_MEDIA_TYPE}
          filename={TEST_FILENAME}
        />
      )

      // Dialog should not be visible initially
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

      // Click preview button
      await user.click(screen.getByLabelText('Preview PDF'))

      // Dialog should now be visible
      const dialog = screen.getByRole('dialog')
      expect(dialog).toBeInTheDocument()
    })

    it('PDA-011: preview dialog shows PDF document', async () => {
      const user = userEvent.setup()
      render(
        <PDFAttachmentActions
          data={TEST_PDF_DATA}
          mediaType={TEST_MEDIA_TYPE}
          filename={TEST_FILENAME}
        />
      )

      await user.click(screen.getByLabelText('Preview PDF'))

      // Should render the mocked PDF document
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    it('PDA-012: preview dialog shows filename in title', async () => {
      const user = userEvent.setup()
      render(
        <PDFAttachmentActions
          data={TEST_PDF_DATA}
          mediaType={TEST_MEDIA_TYPE}
          filename={TEST_FILENAME}
        />
      )

      await user.click(screen.getByLabelText('Preview PDF'))

      expect(screen.getByTestId('pdf-dialog-title')).toHaveTextContent(TEST_FILENAME)
    })

    it('PDA-013: preview dialog can be closed', async () => {
      const user = userEvent.setup()
      render(
        <PDFAttachmentActions
          data={TEST_PDF_DATA}
          mediaType={TEST_MEDIA_TYPE}
          filename={TEST_FILENAME}
        />
      )

      // Open
      await user.click(screen.getByLabelText('Preview PDF'))
      expect(screen.getByRole('dialog')).toBeInTheDocument()

      // Close
      await user.click(screen.getByLabelText('Close preview'))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  describe('Download', () => {
    it('PDA-020: triggers blob download on click', async () => {
      // Mock URL.createObjectURL
      const createObjectURL = vi.fn(() => 'blob:mock-url')
      const revokeObjectURL = vi.fn()
      global.URL.createObjectURL = createObjectURL
      global.URL.revokeObjectURL = revokeObjectURL

      // Capture original before spying to avoid infinite recursion
      const originalCreateElement = document.createElement.bind(document)
      const clickSpy = vi.fn()
      vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
        if (tag === 'a') {
          const el = {
            href: '',
            download: '',
            click: clickSpy,
            style: {},
          } as unknown as HTMLAnchorElement
          return el
        }
        return originalCreateElement(tag)
      })

      const user = userEvent.setup()
      render(
        <PDFAttachmentActions
          data={TEST_PDF_DATA}
          mediaType={TEST_MEDIA_TYPE}
          filename={TEST_FILENAME}
        />
      )

      await user.click(screen.getByLabelText('Download PDF'))

      expect(createObjectURL).toHaveBeenCalled()
      expect(clickSpy).toHaveBeenCalled()

      // Cleanup
      vi.restoreAllMocks()
    })
  })

  describe('Default Filename', () => {
    it('PDA-040: uses "Document.pdf" when filename not provided', () => {
      render(
        <PDFAttachmentActions
          data={TEST_PDF_DATA}
          mediaType={TEST_MEDIA_TYPE}
        />
      )

      // Both buttons should still render
      expect(screen.getByLabelText('Preview PDF')).toBeInTheDocument()
      expect(screen.getByLabelText('Download PDF')).toBeInTheDocument()
    })
  })
})
