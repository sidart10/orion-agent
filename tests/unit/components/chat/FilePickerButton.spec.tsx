/// <reference types="vitest/config" />
/**
 * FilePickerButton Component Tests (RED Phase)
 * Epic: File Upload — Phase 5: UI Components
 *
 * Test IDs: FPB-001 through FPB-031
 *
 * These tests define the contract for FilePickerButton before implementation.
 * All tests should FAIL until src/components/chat/FilePickerButton.tsx is created.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FilePickerButton } from '@/components/chat/FilePickerButton'

describe('FilePickerButton Component', () => {
  const defaultProps = {
    onFilesSelected: vi.fn(),
  }

  describe('Rendering', () => {
    it('FPB-001: renders attachment icon with data-testid="file-picker-button"', () => {
      render(<FilePickerButton {...defaultProps} />)
      const button = screen.getByTestId('file-picker-button')
      expect(button).toBeInTheDocument()
    })

    it('FPB-002: has minimum 44px touch target', () => {
      render(<FilePickerButton {...defaultProps} />)
      const button = screen.getByTestId('file-picker-button')
      expect(button).toHaveClass('min-h-[44px]')
      expect(button).toHaveClass('min-w-[44px]')
    })
  })

  describe('File Selection', () => {
    it('FPB-010: opens file picker on click (hidden input click triggered)', async () => {
      const user = userEvent.setup()
      render(<FilePickerButton {...defaultProps} />)

      const button = screen.getByTestId('file-picker-button')
      const fileInput = document.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement
      expect(fileInput).toBeTruthy()

      // The input should be hidden (not visible to user)
      expect(fileInput.style.display === 'none' || fileInput.hidden).toBe(true)

      // Spy on the hidden input's click
      const clickSpy = vi.spyOn(fileInput, 'click')
      await user.click(button)
      expect(clickSpy).toHaveBeenCalled()
    })

    it('FPB-011: accepts only supported file types via accept attribute', () => {
      render(<FilePickerButton {...defaultProps} />)

      const fileInput = document.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement
      expect(fileInput).toBeTruthy()
      expect(fileInput.getAttribute('accept')).toBe(
        'image/jpeg,image/png,image/gif,image/webp,application/pdf'
      )
    })

    it('FPB-012: supports multiple files when multiple prop is set', () => {
      render(<FilePickerButton {...defaultProps} multiple />)

      const fileInput = document.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement
      expect(fileInput).toBeTruthy()
      expect(fileInput).toHaveAttribute('multiple')
    })

    it('FPB-012b: does not have multiple attribute by default', () => {
      render(<FilePickerButton {...defaultProps} />)

      const fileInput = document.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement
      expect(fileInput).toBeTruthy()
      expect(fileInput).not.toHaveAttribute('multiple')
    })

    it('FPB-013: calls onFilesSelected with selected files', async () => {
      const onFilesSelected = vi.fn()
      render(<FilePickerButton onFilesSelected={onFilesSelected} />)

      const fileInput = document.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement
      expect(fileInput).toBeTruthy()

      const testFile = new File(['hello'], 'test.png', { type: 'image/png' })

      await userEvent.upload(fileInput, testFile)

      expect(onFilesSelected).toHaveBeenCalledTimes(1)
      expect(onFilesSelected).toHaveBeenCalledWith([testFile])
    })
  })

  describe('Disabled State', () => {
    it('FPB-020: respects disabled prop (button is disabled)', () => {
      render(<FilePickerButton {...defaultProps} disabled />)
      const button = screen.getByTestId('file-picker-button')
      expect(button).toBeDisabled()
    })

    it('FPB-021: shows disabled cursor when disabled', () => {
      render(<FilePickerButton {...defaultProps} disabled />)
      const button = screen.getByTestId('file-picker-button')
      expect(button).toHaveClass('cursor-not-allowed')
    })
  })

  describe('Accessibility', () => {
    it('FPB-030: is focusable via keyboard', async () => {
      const user = userEvent.setup()
      render(<FilePickerButton {...defaultProps} />)

      const button = screen.getByTestId('file-picker-button')
      await user.tab()
      expect(button).toHaveFocus()
    })

    it('FPB-031: opens file picker on Enter key', async () => {
      const user = userEvent.setup()
      render(<FilePickerButton {...defaultProps} />)

      const fileInput = document.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement
      expect(fileInput).toBeTruthy()

      const clickSpy = vi.spyOn(fileInput, 'click')
      const button = screen.getByTestId('file-picker-button')

      await user.tab()
      expect(button).toHaveFocus()
      await user.keyboard('{Enter}')

      expect(clickSpy).toHaveBeenCalled()
    })
  })
})
