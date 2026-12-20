/**
 * ProjectSwitchConfirmDialog Tests
 * Phase 3: Dialog Component for Mid-Conversation Project Switching
 *
 * TDD RED Phase — Tests for the confirmation dialog shown when a user
 * switches projects on an active conversation.
 *
 * Test IDs: DIALOG-001 through DIALOG-007
 *
 * These tests MUST FAIL until ProjectSwitchConfirmDialog.tsx is created.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  ProjectSwitchConfirmDialog,
} from '@/components/context/ProjectSwitchConfirmDialog'

// =============================================================================
// Test Suite
// =============================================================================

describe('ProjectSwitchConfirmDialog (Phase 3)', () => {
  it('DIALOG-001: renders with project name for project-switch case', () => {
    render(
      <ProjectSwitchConfirmDialog
        targetProjectName="Finance Tracking"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    // Should mention the project name
    expect(screen.getByText(/Finance Tracking/)).toBeTruthy()
    // Should mention switching
    expect(screen.getByText(/[Ss]witch/)).toBeTruthy()
    // Should mention fresh Claude session or session reset
    expect(screen.getByText(/fresh Claude session|session/i)).toBeTruthy()
  })

  it('DIALOG-002: renders with unlink messaging when targetProjectName is null', () => {
    render(
      <ProjectSwitchConfirmDialog
        targetProjectName={null}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    // Should mention removing
    expect(screen.getByText(/[Rr]emov/)).toBeTruthy()
    // Should mention chat history preservation
    expect(screen.getByText(/chat history.*preserved/i)).toBeTruthy()
  })

  it('DIALOG-003: onConfirm fires when confirm button clicked', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()

    render(
      <ProjectSwitchConfirmDialog
        targetProjectName="Finance Tracking"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    )

    await user.click(screen.getByTestId('dialog-confirm'))

    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('DIALOG-004: onCancel fires when cancel button clicked', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()

    render(
      <ProjectSwitchConfirmDialog
        targetProjectName="Finance Tracking"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    )

    await user.click(screen.getByTestId('dialog-cancel'))

    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('DIALOG-005: has data-testid on root element', () => {
    render(
      <ProjectSwitchConfirmDialog
        targetProjectName="Finance Tracking"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByTestId('project-switch-confirm-dialog')).toBeTruthy()
  })

  it('DIALOG-006: has role="alertdialog" for accessibility', () => {
    render(
      <ProjectSwitchConfirmDialog
        targetProjectName="Finance Tracking"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByRole('alertdialog')).toBeTruthy()
  })

  it('DIALOG-007: has correct aria-label for switch vs unlink', () => {
    // Switch case
    const { unmount } = render(
      <ProjectSwitchConfirmDialog
        targetProjectName="Finance"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    const switchDialog = screen.getByRole('alertdialog')
    expect(switchDialog.getAttribute('aria-label')).toMatch(/[Ss]witch/)

    unmount()

    // Unlink case
    render(
      <ProjectSwitchConfirmDialog
        targetProjectName={null}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    const unlinkDialog = screen.getByRole('alertdialog')
    expect(unlinkDialog.getAttribute('aria-label')).toMatch(/[Rr]emov/)
  })
})
