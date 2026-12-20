/**
 * AttachmentSwitchDialog Component Unit Tests
 * Phase 2: UI Hygiene - Attachment switch confirmation dialog
 *
 * Test ID Convention: ASD-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AttachmentSwitchDialog } from '@/components/chat/AttachmentSwitchDialog'

describe('AttachmentSwitchDialog', () => {
  const defaultProps = {
    attachmentCount: 2,
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ASD-001: Renders dialog with correct test id
  it('ASD-001: renders dialog with alertdialog role', () => {
    render(<AttachmentSwitchDialog {...defaultProps} />)
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  // ASD-002: Shows correct plural attachment count text
  it('ASD-002: shows plural attachment count text for count > 1', () => {
    render(<AttachmentSwitchDialog {...defaultProps} attachmentCount={3} />)
    expect(screen.getByText(/3 unsent attachments/)).toBeInTheDocument()
  })

  // ASD-003: Shows correct singular attachment count text
  it('ASD-003: shows singular attachment text for count = 1', () => {
    render(<AttachmentSwitchDialog {...defaultProps} attachmentCount={1} />)
    expect(screen.getByText(/1 unsent attachment\b/)).toBeInTheDocument()
    // Should NOT say "attachments" (plural)
    expect(screen.queryByText(/1 unsent attachments/)).not.toBeInTheDocument()
  })

  // ASD-004: "Stay" button calls onCancel
  it('ASD-004: Stay button calls onCancel when clicked', async () => {
    const user = userEvent.setup()
    render(<AttachmentSwitchDialog {...defaultProps} />)
    await user.click(screen.getByTestId('dialog-cancel'))
    expect(defaultProps.onCancel).toHaveBeenCalledTimes(1)
  })

  // ASD-005: "Discard & Switch" button calls onConfirm
  it('ASD-005: Discard & Switch button calls onConfirm when clicked', async () => {
    const user = userEvent.setup()
    render(<AttachmentSwitchDialog {...defaultProps} />)
    await user.click(screen.getByTestId('dialog-confirm'))
    expect(defaultProps.onConfirm).toHaveBeenCalledTimes(1)
  })

  // ASD-006: Uses Button components (not raw <button> elements)
  it('ASD-006: uses Button components from design system', () => {
    const { container } = render(<AttachmentSwitchDialog {...defaultProps} />)
    // Raw <button> elements should not exist -- Button component renders <button> with
    // specific classes from buttonVariants (cva). Check that the cancel/confirm buttons
    // have the design system classes (inline-flex from buttonVariants base).
    const cancelBtn = screen.getByTestId('dialog-cancel')
    const confirmBtn = screen.getByTestId('dialog-confirm')

    // Button component always applies 'inline-flex' from base cva styles
    expect(cancelBtn.className).toContain('inline-flex')
    expect(confirmBtn.className).toContain('inline-flex')
  })

  // ASD-007: Uses orion-surface for card background (not bg-orion-bg-white)
  it('ASD-007: uses orion-surface for card background', () => {
    const { container } = render(<AttachmentSwitchDialog {...defaultProps} />)
    const dialog = screen.getByRole('alertdialog')
    // The inner card div should use bg-orion-surface
    const card = dialog.querySelector('[class*="bg-orion-surface"]')
    expect(card).not.toBeNull()
  })

  // ASD-008: Does not use forbidden text-white class
  it('ASD-008: does not use text-white class', () => {
    const { container } = render(<AttachmentSwitchDialog {...defaultProps} />)
    const allElements = container.querySelectorAll('*')
    for (const el of allElements) {
      // text-white is forbidden by orion-design-tokens.md
      // Button variant="destructive" handles contrast automatically
      expect(el.className).not.toContain('text-white')
    }
  })

  // ASD-009: Does not use rounded classes (no-op with global border-radius: 0)
  it('ASD-009: does not use rounded classes on dialog elements', () => {
    const { container } = render(<AttachmentSwitchDialog {...defaultProps} />)
    // Check the dialog card (not buttons, since Button uses rounded-none internally)
    const dialog = screen.getByRole('alertdialog')
    const card = dialog.firstElementChild as HTMLElement
    // Should not have 'rounded' standalone class (but 'rounded-none' from Button is ok)
    const classStr = card?.className || ''
    // Match 'rounded' but not 'rounded-none'
    const hasRounded = /\brounded\b(?!-none)/.test(classStr)
    expect(hasRounded).toBe(false)
  })

  // ASD-010: Shows "Discard & Switch" text on confirm button
  it('ASD-010: shows correct button labels', () => {
    render(<AttachmentSwitchDialog {...defaultProps} />)
    expect(screen.getByText('Stay')).toBeInTheDocument()
    expect(screen.getByText('Discard & Switch')).toBeInTheDocument()
  })

  // ASD-011: Has aria-modal="true" for screen readers
  it('ASD-011: has aria-modal attribute', () => {
    render(<AttachmentSwitchDialog {...defaultProps} />)
    expect(screen.getByRole('alertdialog')).toHaveAttribute('aria-modal', 'true')
  })

  // ASD-012: Has aria-labelledby pointing to heading
  it('ASD-012: has aria-labelledby pointing to dialog title', () => {
    render(<AttachmentSwitchDialog {...defaultProps} />)
    const dialog = screen.getByRole('alertdialog')
    const labelledBy = dialog.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    const heading = document.getElementById(labelledBy!)
    expect(heading).not.toBeNull()
    expect(heading!.textContent).toBe('Unsent Attachments')
  })

  // ASD-013: Escape key calls onCancel
  it('ASD-013: Escape key dismisses dialog', async () => {
    const user = userEvent.setup()
    render(<AttachmentSwitchDialog {...defaultProps} />)
    await user.keyboard('{Escape}')
    expect(defaultProps.onCancel).toHaveBeenCalledTimes(1)
  })

  // ASD-014: Backdrop click calls onCancel
  it('ASD-014: clicking backdrop dismisses dialog', async () => {
    const user = userEvent.setup()
    render(<AttachmentSwitchDialog {...defaultProps} />)
    // Click the backdrop (the outer fixed overlay), not the card
    const backdrop = screen.getByRole('alertdialog')
    await user.click(backdrop)
    expect(defaultProps.onCancel).toHaveBeenCalledTimes(1)
  })

  // ASD-015: Clicking inside card does NOT dismiss dialog
  it('ASD-015: clicking card content does not dismiss dialog', async () => {
    const user = userEvent.setup()
    render(<AttachmentSwitchDialog {...defaultProps} />)
    // Click the heading text (inside the card, not the backdrop)
    await user.click(screen.getByText('Unsent Attachments'))
    expect(defaultProps.onCancel).not.toHaveBeenCalled()
    expect(defaultProps.onConfirm).not.toHaveBeenCalled()
  })
})
