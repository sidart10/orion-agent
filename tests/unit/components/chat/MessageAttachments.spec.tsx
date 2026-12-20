/// <reference types="vitest/config" />
/**
 * MessageAttachments Component Tests
 * Epic: File Upload — Phase 9: Message Display
 *
 * TDD Phase: RED — Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests for rendering file attachments in chat messages:
 * - Image thumbnails from base64 and URL sources
 * - Image lightbox on click
 * - Image grid for multiple images
 * - PDF cards with filename and icon
 * - Mixed content (images + PDFs)
 * - Accessibility (alt text)
 *
 * Test ID Convention: MA-{SEQ} (MessageAttachments)
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MessageAttachments } from '@/components/chat/MessageAttachments'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'

// =============================================================================
// Mock ImageLightbox — we just verify it receives the right props
// =============================================================================

vi.mock('@/components/chat/ImageLightbox', () => ({
  ImageLightbox: ({
    src,
    alt,
    isOpen,
    onClose,
  }: {
    src: string
    alt?: string
    isOpen: boolean
    onClose: () => void
  }) =>
    isOpen ? (
      <div data-testid="image-lightbox" data-src={src} data-alt={alt}>
        <button data-testid="lightbox-close" onClick={onClose}>
          Close
        </button>
      </div>
    ) : null,
}))

// =============================================================================
// Mock PDFAttachmentActions — shallow render
// =============================================================================

vi.mock('@/components/chat/PDFAttachmentActions', () => ({
  PDFAttachmentActions: ({
    data,
    mediaType,
    filename,
  }: {
    data: string
    mediaType: string
    filename?: string
  }) => (
    <div
      data-testid="pdf-attachment-actions"
      data-filename={filename}
      data-media-type={mediaType}
    />
  ),
}))

// =============================================================================
// Test Data Fixtures
// =============================================================================

const base64ImageBlock: ContentBlockParam = {
  type: 'image',
  source: {
    type: 'base64',
    media_type: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  },
}

const urlImageBlock: ContentBlockParam = {
  type: 'image',
  source: {
    type: 'url',
    url: 'https://example.com/photo.png',
  },
}

const pdfBlock: ContentBlockParam = {
  type: 'document',
  source: {
    type: 'base64',
    media_type: 'application/pdf',
    data: 'JVBERi0xLjQKJcfsj6IKMSAwIG9iago=',
  },
}

const textBlock: ContentBlockParam = {
  type: 'text',
  text: 'Here is my question',
}

// =============================================================================
// Tests
// =============================================================================

describe('MessageAttachments Component', () => {
  describe('Image Rendering', () => {
    it('MA-001: renders image thumbnail from base64 source', () => {
      render(<MessageAttachments contentBlocks={[base64ImageBlock]} />)

      const img = screen.getByRole('img')
      expect(img).toBeInTheDocument()
      // Should construct data URL from base64 source
      expect(img).toHaveAttribute(
        'src',
        `data:image/png;base64,${(base64ImageBlock.source as { data: string }).data}`
      )
    })

    it('MA-001b: renders image thumbnail from URL source', () => {
      render(<MessageAttachments contentBlocks={[urlImageBlock]} />)

      const img = screen.getByRole('img')
      expect(img).toBeInTheDocument()
      expect(img).toHaveAttribute('src', 'https://example.com/photo.png')
    })

    it('MA-002: opens lightbox on image click', async () => {
      const user = userEvent.setup()
      render(<MessageAttachments contentBlocks={[base64ImageBlock]} />)

      // Lightbox should not be visible initially
      expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument()

      // Click the thumbnail
      const img = screen.getByRole('img')
      await user.click(img)

      // Lightbox should now be visible
      const lightbox = screen.getByTestId('image-lightbox')
      expect(lightbox).toBeInTheDocument()
    })

    it('MA-002b: lightbox closes when onClose is called', async () => {
      const user = userEvent.setup()
      render(<MessageAttachments contentBlocks={[base64ImageBlock]} />)

      // Open lightbox
      await user.click(screen.getByRole('img'))
      expect(screen.getByTestId('image-lightbox')).toBeInTheDocument()

      // Close lightbox
      await user.click(screen.getByTestId('lightbox-close'))
      expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument()
    })

    it('MA-003: shows image grid for multiple images', () => {
      const blocks: ContentBlockParam[] = [
        base64ImageBlock,
        urlImageBlock,
        {
          type: 'image',
          source: {
            type: 'url',
            url: 'https://example.com/photo2.png',
          },
        },
      ]

      render(<MessageAttachments contentBlocks={blocks} />)

      const images = screen.getAllByRole('img')
      expect(images).toHaveLength(3)

      // Should have a grid container
      const grid = screen.getByTestId('image-grid')
      expect(grid).toBeInTheDocument()
    })
  })

  describe('PDF Rendering', () => {
    it('MA-010: shows PDF card for document block', () => {
      render(<MessageAttachments contentBlocks={[pdfBlock]} />)

      const pdfCard = screen.getByTestId('pdf-card')
      expect(pdfCard).toBeInTheDocument()
    })

    it('MA-011: shows PDF filename (default when not provided)', () => {
      render(<MessageAttachments contentBlocks={[pdfBlock]} />)

      // Should show default filename
      expect(screen.getByText('Document.pdf')).toBeInTheDocument()
    })

    it('MA-011b: renders PDFAttachmentActions for document block', () => {
      render(<MessageAttachments contentBlocks={[pdfBlock]} />)

      const actions = screen.getByTestId('pdf-attachment-actions')
      expect(actions).toBeInTheDocument()
      expect(actions).toHaveAttribute('data-media-type', 'application/pdf')
    })
  })

  describe('Mixed Content', () => {
    it('MA-020: renders both images and PDFs when mixed', () => {
      render(
        <MessageAttachments
          contentBlocks={[base64ImageBlock, pdfBlock, urlImageBlock]}
        />
      )

      // Should have 2 images
      const images = screen.getAllByRole('img')
      expect(images).toHaveLength(2)

      // Should have 1 PDF card
      const pdfCard = screen.getByTestId('pdf-card')
      expect(pdfCard).toBeInTheDocument()
    })

    it('MA-020b: text blocks are filtered out (not rendered)', () => {
      render(
        <MessageAttachments
          contentBlocks={[textBlock, base64ImageBlock]}
        />
      )

      // Only image should render, not the text block
      const images = screen.getAllByRole('img')
      expect(images).toHaveLength(1)

      // Text content should NOT be rendered by MessageAttachments
      expect(screen.queryByText('Here is my question')).not.toBeInTheDocument()
    })
  })

  describe('Accessibility', () => {
    it('MA-030: has alt text for images (default "Attached image")', () => {
      render(<MessageAttachments contentBlocks={[base64ImageBlock]} />)

      const img = screen.getByRole('img')
      expect(img).toHaveAttribute('alt', 'Attached image')
    })

    it('MA-030b: uses custom alt text via filenames prop', () => {
      render(
        <MessageAttachments
          contentBlocks={[base64ImageBlock]}
          filenames={['vacation-photo.png']}
        />
      )

      const img = screen.getByRole('img')
      expect(img).toHaveAttribute('alt', 'vacation-photo.png')
    })

    it('MA-031: PDF card has descriptive label', () => {
      render(<MessageAttachments contentBlocks={[pdfBlock]} />)

      const pdfCard = screen.getByTestId('pdf-card')
      expect(pdfCard).toHaveAttribute('role', 'group')
      expect(pdfCard).toHaveAttribute('aria-label')
    })
  })

  describe('Edge Cases', () => {
    it('MA-040: renders nothing when contentBlocks is empty', () => {
      const { container } = render(
        <MessageAttachments contentBlocks={[]} />
      )

      // Should render nothing
      expect(container.firstChild).toBeNull()
    })

    it('MA-041: renders nothing when only text blocks', () => {
      const { container } = render(
        <MessageAttachments contentBlocks={[textBlock]} />
      )

      expect(container.firstChild).toBeNull()
    })

    it('MA-042: single image does not use grid layout', () => {
      render(<MessageAttachments contentBlocks={[base64ImageBlock]} />)

      // Should NOT have grid container for single image
      expect(screen.queryByTestId('image-grid')).not.toBeInTheDocument()

      // Should still show the image
      expect(screen.getByRole('img')).toBeInTheDocument()
    })
  })
})
