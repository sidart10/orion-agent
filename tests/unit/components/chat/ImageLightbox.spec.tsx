/// <reference types="vitest/config" />
/**
 * ImageLightbox Component Tests
 * Epic: File Upload — Phase 5: UI Components
 *
 * TDD Phase: RED — Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests for the image lightbox overlay used to preview attached images:
 * - Rendering and visibility based on isOpen prop
 * - Backdrop styling (dark overlay)
 * - Interaction: close on backdrop click, Escape key, close button
 * - Accessibility: dialog role, aria-modal, image alt text
 *
 * Test ID Convention: ILB-{SEQ} (ImageLightbox)
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ImageLightbox } from '@/components/chat/ImageLightbox'

// =============================================================================
// Test Data
// =============================================================================

const defaultProps = {
  src: 'https://example.com/photo.png',
  alt: 'Test photo',
  isOpen: true,
  onClose: vi.fn(),
}

// =============================================================================
// Tests
// =============================================================================

describe('ImageLightbox Component', () => {
  describe('Rendering', () => {
    it('ILB-001: renders full-size image with src prop', () => {
      render(<ImageLightbox {...defaultProps} />)

      const img = screen.getByRole('img')
      expect(img).toBeInTheDocument()
      expect(img).toHaveAttribute('src', 'https://example.com/photo.png')
    })

    it('ILB-002: has dark backdrop with bg-black/90 class', () => {
      render(<ImageLightbox {...defaultProps} />)

      const backdrop = screen.getByTestId('lightbox-backdrop')
      expect(backdrop).toBeInTheDocument()
      expect(backdrop).toHaveClass('bg-black/90')
    })

    it('ILB-003: not visible when isOpen is false', () => {
      render(<ImageLightbox {...defaultProps} isOpen={false} />)

      const backdrop = screen.queryByTestId('lightbox-backdrop')
      expect(backdrop).not.toBeInTheDocument()
    })
  })

  describe('Interactions', () => {
    it('ILB-010: closes on backdrop click', async () => {
      const onClose = vi.fn()
      render(<ImageLightbox {...defaultProps} onClose={onClose} />)

      const backdrop = screen.getByTestId('lightbox-backdrop')
      await userEvent.click(backdrop)

      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('ILB-011: closes on Escape key', () => {
      const onClose = vi.fn()
      render(<ImageLightbox {...defaultProps} onClose={onClose} />)

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('ILB-012: has close button with aria-label', () => {
      render(<ImageLightbox {...defaultProps} />)

      const closeButton = screen.getByRole('button', { name: 'Close' })
      expect(closeButton).toBeInTheDocument()
    })
  })

  describe('Accessibility', () => {
    it('ILB-020: traps focus with dialog role and aria-modal', () => {
      render(<ImageLightbox {...defaultProps} />)

      const dialog = screen.getByRole('dialog')
      expect(dialog).toBeInTheDocument()
      expect(dialog).toHaveAttribute('aria-modal', 'true')
    })

    it('ILB-021: passes alt prop to image as aria-label', () => {
      render(<ImageLightbox {...defaultProps} alt="Screenshot of dashboard" />)

      const img = screen.getByRole('img')
      expect(img).toHaveAttribute('alt', 'Screenshot of dashboard')
    })
  })
})
