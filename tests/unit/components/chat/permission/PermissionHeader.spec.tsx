/**
 * PermissionHeader Component Tests
 *
 * Header section of the expanded permission block.
 * Test IDs: PERM-HDR-001 through PERM-HDR-012
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PermissionHeader } from '@/components/chat/permission'
import {
  createMockPermissionRequest,
  createHighDangerRequest,
  createLowDangerRequest,
} from '../../../../utils/permission-mocks'

describe('PermissionHeader Component', () => {
  describe('Display', () => {
    it('PERM-HDR-001: shows friendly permission title', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionHeader
          request={request}

          onCollapse={vi.fn()}
        />
      )

      // Warm UI: friendlier text instead of alarming uppercase
      expect(screen.getByText('Permission needed')).toBeInTheDocument()
    })

    it('PERM-HDR-002: shows tool name badge', () => {
      const request = createMockPermissionRequest({ toolName: 'Grep' })
      render(
        <PermissionHeader
          request={request}

          onCollapse={vi.fn()}
        />
      )

      const badge = screen.getByTestId('permission-tool-badge')
      expect(badge).toHaveTextContent('Grep')
    })

    it('PERM-HDR-004: shows warning icon for high danger', () => {
      const request = createHighDangerRequest()
      render(
        <PermissionHeader
          request={request}
          onCollapse={vi.fn()}
        />
      )

      const warningIcon = screen.getByTestId('permission-danger-icon')
      expect(warningIcon).toBeInTheDocument()
      // Should be AlertTriangle icon
    })

    it('PERM-HDR-005: shows collapse toggle button', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionHeader
          request={request}

          onCollapse={vi.fn()}
        />
      )

      const collapseToggle = screen.getByTestId('permission-collapse-toggle')
      expect(collapseToggle).toBeInTheDocument()
      // Should contain ChevronUp icon
      expect(collapseToggle.querySelector('svg')).toBeInTheDocument()
    })
  })

  describe('Styling', () => {
    it('PERM-HDR-006: applies border-b class for bottom border', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionHeader
          request={request}

          onCollapse={vi.fn()}
        />
      )

      const header = screen.getByTestId('permission-header')
      expect(header).toHaveClass('border-b')
    })

    it('PERM-HDR-007: uses 13px font for header text', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionHeader
          request={request}

          onCollapse={vi.fn()}
        />
      )

      const title = screen.getByText('Permission needed')
      expect(title).toHaveClass('text-sm', 'font-medium', 'text-orion-fg')
    })

    it('PERM-HDR-008: badge has correct styling', () => {
      const request = createMockPermissionRequest({ toolName: 'Bash' })
      render(
        <PermissionHeader
          request={request}

          onCollapse={vi.fn()}
        />
      )

      const badge = screen.getByTestId('permission-tool-badge')
      // Badge should have pill styling without rounded corners (per design system)
      expect(badge).toHaveClass('px-2', 'py-0.5')
      expect(badge).toHaveClass('bg-orion-fg-muted/8')
      expect(badge).toHaveClass('text-orion-fg-muted')
    })
  })

  describe('Interaction', () => {
    it('PERM-HDR-009: calls onCollapse when toggle clicked', async () => {
      const user = userEvent.setup()
      const onCollapse = vi.fn()
      const request = createMockPermissionRequest()

      render(
        <PermissionHeader
          request={request}

          onCollapse={onCollapse}
        />
      )

      const collapseToggle = screen.getByTestId('permission-collapse-toggle')
      await user.click(collapseToggle)

      expect(onCollapse).toHaveBeenCalled()
    })

    it('PERM-HDR-010: sets aria-expanded on toggle', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionHeader
          request={request}

          onCollapse={vi.fn()}
        />
      )

      const collapseToggle = screen.getByTestId('permission-collapse-toggle')
      expect(collapseToggle).toHaveAttribute('aria-expanded', 'true')
    })
  })

})
