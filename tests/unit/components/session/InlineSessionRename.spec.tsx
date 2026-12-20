/**
 * InlineSessionRename Component Unit Tests
 * Phase 4-7: Session Management - Inline Rename
 *
 * Test ID Convention: ISR-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { InlineSessionRename } from '@/components/session/InlineSessionRename'

describe('InlineSessionRename', () => {
  const defaultProps = {
    currentTitle: 'Original Title',
    onSave: vi.fn(),
    onCancel: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ISR-001: Renders an input with current title
  it('ISR-001: renders an input with current title as value', () => {
    render(<InlineSessionRename {...defaultProps} />)
    const input = screen.getByRole('textbox')
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('Original Title')
  })

  // ISR-002: Input is focused on mount
  it('ISR-002: input is focused on mount', () => {
    render(<InlineSessionRename {...defaultProps} />)
    const input = screen.getByRole('textbox')
    expect(input).toHaveFocus()
  })

  // ISR-003: Calls onSave when Enter is pressed with a new title
  it('ISR-003: calls onSave on Enter with new title', async () => {
    const user = userEvent.setup()
    render(<InlineSessionRename {...defaultProps} />)
    const input = screen.getByRole('textbox')
    await user.clear(input)
    await user.type(input, 'New Title{Enter}')
    expect(defaultProps.onSave).toHaveBeenCalledWith('New Title')
  })

  // ISR-004: Calls onCancel when Escape is pressed
  it('ISR-004: calls onCancel on Escape', async () => {
    const user = userEvent.setup()
    render(<InlineSessionRename {...defaultProps} />)
    const input = screen.getByRole('textbox')
    await user.type(input, '{Escape}')
    expect(defaultProps.onCancel).toHaveBeenCalled()
  })

  // ISR-005: Calls onCancel when title unchanged on Enter
  it('ISR-005: calls onCancel when title unchanged on Enter', async () => {
    const user = userEvent.setup()
    render(<InlineSessionRename {...defaultProps} />)
    const input = screen.getByRole('textbox')
    await user.type(input, '{Enter}')
    expect(defaultProps.onCancel).toHaveBeenCalled()
    expect(defaultProps.onSave).not.toHaveBeenCalled()
  })

  // ISR-006: Calls onCancel when title is only whitespace
  it('ISR-006: calls onCancel when title is empty/whitespace', async () => {
    const user = userEvent.setup()
    render(<InlineSessionRename {...defaultProps} />)
    const input = screen.getByRole('textbox')
    await user.clear(input)
    await user.type(input, '   {Enter}')
    expect(defaultProps.onCancel).toHaveBeenCalled()
    expect(defaultProps.onSave).not.toHaveBeenCalled()
  })

  // ISR-007: Has max length of 80
  it('ISR-007: has maxLength of 80', () => {
    render(<InlineSessionRename {...defaultProps} />)
    const input = screen.getByRole('textbox')
    expect(input).toHaveAttribute('maxLength', '80')
  })

  // ISR-008: Has border-orion-gold styling
  it('ISR-008: has gold underline styling', () => {
    render(<InlineSessionRename {...defaultProps} />)
    const input = screen.getByRole('textbox')
    expect(input).toHaveClass('border-orion-gold')
  })

  // ISR-009: Trims whitespace before saving
  it('ISR-009: trims whitespace before saving', async () => {
    const user = userEvent.setup()
    render(<InlineSessionRename {...defaultProps} />)
    const input = screen.getByRole('textbox')
    await user.clear(input)
    await user.type(input, '  Trimmed Title  {Enter}')
    expect(defaultProps.onSave).toHaveBeenCalledWith('Trimmed Title')
  })

  // ISR-010: Applies className prop
  it('ISR-010: applies additional className', () => {
    render(<InlineSessionRename {...defaultProps} className="custom-class" />)
    const input = screen.getByRole('textbox')
    expect(input).toHaveClass('custom-class')
  })
})
