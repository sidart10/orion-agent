/**
 * PermissionActions Component Tests
 *
 * Action buttons (Allow, Deny, Edit) for the permission block.
 * Test IDs: PERM-ACT-001 through PERM-ACT-020
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PermissionActions } from '@/components/chat/permission'
import {
  createMockPermissionRequest,
  createHighDangerRequest,
  createLowDangerRequest,
} from '../../../../utils/permission-mocks'

describe('PermissionActions Component', () => {
  describe('Button Rendering', () => {
    it('PERM-ACT-001: renders Deny button', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const denyButton = screen.getByTestId('permission-deny-button')
      expect(denyButton).toBeInTheDocument()
      expect(denyButton).toHaveTextContent('Deny')
    })

    it('PERM-ACT-002: renders Allow button', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const allowButton = screen.getByTestId('permission-allow-button')
      expect(allowButton).toBeInTheDocument()
      expect(allowButton).toHaveTextContent('Allow')
    })

    it('PERM-ACT-003: renders Edit button for editable inputs', () => {
      const request = createMockPermissionRequest({ toolName: 'Bash' })
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
          onEdit={vi.fn()}
          editable={true}
        />
      )

      const editButton = screen.getByTestId('permission-edit-button')
      expect(editButton).toBeInTheDocument()
      expect(editButton).toHaveTextContent('Edit')
    })

    it('PERM-ACT-004: hides Edit button when not editable', () => {
      const request = createMockPermissionRequest({ toolName: 'Bash' })
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
          editable={false}
        />
      )

      expect(screen.queryByTestId('permission-edit-button')).not.toBeInTheDocument()
    })

    it('PERM-ACT-005: Deny button has outline variant', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const denyButton = screen.getByTestId('permission-deny-button')
      // Outline variant: transparent bg, border, text color
      expect(denyButton).toHaveClass('border')
      expect(denyButton).toHaveClass('bg-transparent')
    })

    it('PERM-ACT-006: Allow button has primary variant', () => {
      const request = createLowDangerRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const allowButton = screen.getByTestId('permission-allow-button')
      // Primary variant: gold fill with dark ink (brand primary action)
      expect(allowButton).toHaveClass('bg-orion-gold')
      expect(allowButton).toHaveClass('text-[#1A1A1A]')
    })

    it('PERM-ACT-007: Allow button has checkmark icon', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const allowButton = screen.getByTestId('permission-allow-button')
      const icon = allowButton.querySelector('svg')
      expect(icon).toBeInTheDocument()
    })
  })

  describe('Click Handlers', () => {
    it('PERM-ACT-008: calls onDeny when Deny clicked', async () => {
      const user = userEvent.setup()
      const onDeny = vi.fn()
      const request = createMockPermissionRequest()

      render(
        <PermissionActions
          request={request}
          onDeny={onDeny}
          onAllow={vi.fn()}
        />
      )

      const denyButton = screen.getByTestId('permission-deny-button')
      await user.click(denyButton)

      expect(onDeny).toHaveBeenCalled()
    })

    it('PERM-ACT-009: calls onAllow when Allow clicked', async () => {
      const user = userEvent.setup()
      const onAllow = vi.fn()
      const request = createMockPermissionRequest()

      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={onAllow}
        />
      )

      const allowButton = screen.getByTestId('permission-allow-button')
      await user.click(allowButton)

      expect(onAllow).toHaveBeenCalled()
    })

    it('PERM-ACT-010: calls onEdit when Edit clicked', async () => {
      const user = userEvent.setup()
      const onEdit = vi.fn()
      const request = createMockPermissionRequest({ toolName: 'Bash' })

      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
          onEdit={onEdit}
          editable={true}
        />
      )

      const editButton = screen.getByTestId('permission-edit-button')
      await user.click(editButton)

      expect(onEdit).toHaveBeenCalled()
    })
  })

  describe('Disabled State', () => {
    it('PERM-ACT-011: disables all buttons when isSubmitting=true', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
          onEdit={vi.fn()}
          editable={true}
          isSubmitting={true}
        />
      )

      expect(screen.getByTestId('permission-deny-button')).toBeDisabled()
      expect(screen.getByTestId('permission-allow-button')).toBeDisabled()
      expect(screen.getByTestId('permission-edit-button')).toBeDisabled()
    })

    it('PERM-ACT-012: shows spinner in Allow button when submitting', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
          isSubmitting={true}
        />
      )

      const allowButton = screen.getByTestId('permission-allow-button')
      const spinner = allowButton.querySelector('[data-testid="permission-submit-spinner"]')
      expect(spinner).toBeInTheDocument()
    })

    it('PERM-ACT-013: disables buttons when disabled=true', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
          onEdit={vi.fn()}
          editable={true}
          disabled={true}
        />
      )

      expect(screen.getByTestId('permission-deny-button')).toBeDisabled()
      expect(screen.getByTestId('permission-allow-button')).toBeDisabled()
      expect(screen.getByTestId('permission-edit-button')).toBeDisabled()
    })
  })

  describe('Keyboard Shortcuts', () => {
    it('PERM-ACT-014: Cmd/Ctrl+Enter triggers Allow', async () => {
      const user = userEvent.setup()
      const onAllow = vi.fn()
      const request = createMockPermissionRequest()

      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={onAllow}
        />
      )

      // Focus within the actions container
      const actions = screen.getByTestId('permission-actions')
      actions.focus()

      await user.keyboard('{Meta>}{Enter}{/Meta}')

      expect(onAllow).toHaveBeenCalled()
    })

    it('PERM-ACT-015: Escape triggers Deny', async () => {
      const user = userEvent.setup()
      const onDeny = vi.fn()
      const request = createMockPermissionRequest()

      render(
        <PermissionActions
          request={request}
          onDeny={onDeny}
          onAllow={vi.fn()}
        />
      )

      // Focus within the actions container
      const actions = screen.getByTestId('permission-actions')
      actions.focus()

      await user.keyboard('{Escape}')

      expect(onDeny).toHaveBeenCalled()
    })

    it('PERM-ACT-016: shows keyboard hints on buttons', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const allowButton = screen.getByTestId('permission-allow-button')
      const denyButton = screen.getByTestId('permission-deny-button')

      // Should show keyboard hints
      expect(allowButton.textContent).toMatch(/\+Enter/)
      expect(denyButton.textContent).toMatch(/Esc/)
    })
  })

  describe('Danger-Aware Styling', () => {
    it('PERM-ACT-017: Allow button is red for high danger', () => {
      const request = createHighDangerRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const allowButton = screen.getByTestId('permission-allow-button')
      expect(allowButton).toHaveClass('bg-orion-error')
    })

    it('PERM-ACT-018: Allow button is gold for low danger', () => {
      const request = createLowDangerRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const allowButton = screen.getByTestId('permission-allow-button')
      expect(allowButton).toHaveClass('bg-orion-gold')
    })

    it('PERM-ACT-019: Deny button is primary for high danger', () => {
      const request = createHighDangerRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const denyButton = screen.getByTestId('permission-deny-button')
      // For high danger, Deny should be more prominent (recommended action)
      expect(denyButton).toHaveClass('bg-orion-fg')
      expect(denyButton).toHaveClass('text-white')
    })

    it('PERM-ACT-020: button order swaps for high danger (Deny first)', () => {
      const request = createHighDangerRequest()
      render(
        <PermissionActions
          request={request}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )

      const actions = screen.getByTestId('permission-actions')
      const buttons = actions.querySelectorAll('button')

      // For high danger, Deny should come first (visually on the left)
      expect(buttons[0]).toHaveAttribute('data-testid', 'permission-deny-button')
      expect(buttons[buttons.length - 1]).toHaveAttribute('data-testid', 'permission-allow-button')
    })
  })

  describe('Allow split-button menu (Option B)', () => {
    it('PERM-ACT-021: renders the ▾ menu trigger when onAllowAlways is provided', () => {
      render(
        <PermissionActions
          request={createLowDangerRequest()}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
          onAllowAlways={vi.fn()}
        />
      )
      expect(screen.getByTestId('permission-allow-menu-trigger')).toBeInTheDocument()
    })

    it('PERM-ACT-022: hides the ▾ menu trigger when onAllowAlways is omitted (plain Allow)', () => {
      render(
        <PermissionActions
          request={createLowDangerRequest()}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
        />
      )
      expect(screen.queryByTestId('permission-allow-menu-trigger')).not.toBeInTheDocument()
    })

    it('PERM-ACT-023: opening the menu reveals Allow once + Always allow items', async () => {
      const user = userEvent.setup()
      render(
        <PermissionActions
          request={createLowDangerRequest()}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
          onAllowAlways={vi.fn()}
        />
      )
      // Menu is closed until the ▾ is clicked
      expect(screen.queryByTestId('permission-allow-menu')).not.toBeInTheDocument()
      await user.click(screen.getByTestId('permission-allow-menu-trigger'))
      expect(screen.getByTestId('permission-allow-menu')).toBeInTheDocument()
      expect(screen.getByTestId('permission-allow-once-item')).toBeInTheDocument()
      expect(screen.getByTestId('permission-allow-always-item')).toBeInTheDocument()
    })

    it('PERM-ACT-024: "Always allow this tool" calls onAllowAlways', async () => {
      const user = userEvent.setup()
      const onAllowAlways = vi.fn()
      render(
        <PermissionActions
          request={createLowDangerRequest()}
          onDeny={vi.fn()}
          onAllow={vi.fn()}
          onAllowAlways={onAllowAlways}
        />
      )
      await user.click(screen.getByTestId('permission-allow-menu-trigger'))
      await user.click(screen.getByTestId('permission-allow-always-item'))
      expect(onAllowAlways).toHaveBeenCalledTimes(1)
    })

    it('PERM-ACT-025: "Allow once" menu item calls onAllow', async () => {
      const user = userEvent.setup()
      const onAllow = vi.fn()
      render(
        <PermissionActions
          request={createLowDangerRequest()}
          onDeny={vi.fn()}
          onAllow={onAllow}
          onAllowAlways={vi.fn()}
        />
      )
      await user.click(screen.getByTestId('permission-allow-menu-trigger'))
      await user.click(screen.getByTestId('permission-allow-once-item'))
      expect(onAllow).toHaveBeenCalledTimes(1)
    })
  })
})
