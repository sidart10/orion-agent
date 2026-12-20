/**
 * PermissionBlock Component Tests
 *
 * Core container component for inline permission UI.
 * Test IDs: PERM-BLOCK-001 through PERM-BLOCK-039
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PermissionBlock } from '@/components/chat/permission'
import {
  createMockPermissionRequest,
  createHighDangerRequest,
  createMediumDangerRequest,
  createLowDangerRequest,
} from '../../../../utils/permission-mocks'

// Mock the IPC permission module
vi.mock('@/lib/ipc/permission', () => ({
  respondToPermission: vi.fn(),
  saveToolMemory: vi.fn(),
}))

describe('PermissionBlock Component', () => {
  describe('Layout and Structure', () => {
    it('PERM-BLOCK-001: renders with correct max-width (520px)', () => {
      const request = createMockPermissionRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      expect(block).toHaveClass('max-w-[520px]')
    })

    it('PERM-BLOCK-002: has sharp corners (0px border radius)', () => {
      const request = createMockPermissionRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      // Should NOT have any rounded-* classes
      expect(block.className).not.toMatch(/rounded-/)
    })

    it('PERM-BLOCK-003: has 2px border', () => {
      const request = createMockPermissionRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      expect(block).toHaveClass('border')
    })

    it('PERM-BLOCK-004: applies bg-orion-surface background', () => {
      const request = createMockPermissionRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      expect(block).toHaveClass('bg-orion-surface')
    })

    it('PERM-BLOCK-005: has data-testid="permission-block"', () => {
      const request = createMockPermissionRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      expect(screen.getByTestId('permission-block')).toBeInTheDocument()
    })
  })

  describe('Collapsed/Expanded State', () => {
    it('PERM-BLOCK-006: renders collapsed by default for low danger', () => {
      const request = createLowDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      expect(screen.getByTestId('permission-collapsed')).toBeInTheDocument()
      expect(screen.queryByTestId('permission-expanded')).not.toBeInTheDocument()
    })

    it('PERM-BLOCK-007: renders collapsed by default for medium danger', () => {
      const request = createMediumDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      expect(screen.getByTestId('permission-collapsed')).toBeInTheDocument()
      expect(screen.queryByTestId('permission-expanded')).not.toBeInTheDocument()
    })

    it('PERM-BLOCK-008: renders expanded by default for high danger', () => {
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      expect(screen.getByTestId('permission-expanded')).toBeInTheDocument()
      expect(screen.queryByTestId('permission-collapsed')).not.toBeInTheDocument()
    })

    it('PERM-BLOCK-009: expands on click when collapsed', async () => {
      const user = userEvent.setup()
      const request = createLowDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const collapsed = screen.getByTestId('permission-collapsed')
      await user.click(collapsed)

      expect(screen.getByTestId('permission-expanded')).toBeInTheDocument()
      expect(screen.queryByTestId('permission-collapsed')).not.toBeInTheDocument()
    })

    it('PERM-BLOCK-010: collapses on second click when expanded', async () => {
      const user = userEvent.setup()
      const request = createLowDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      // First click to expand
      const collapsed = screen.getByTestId('permission-collapsed')
      await user.click(collapsed)

      // Now click the collapse toggle in header
      const collapseToggle = screen.getByTestId('permission-collapse-toggle')
      await user.click(collapseToggle)

      expect(screen.getByTestId('permission-collapsed')).toBeInTheDocument()
      expect(screen.queryByTestId('permission-expanded')).not.toBeInTheDocument()
    })

    it('PERM-BLOCK-011: sets data-expanded attribute correctly', () => {
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      expect(block).toHaveAttribute('data-expanded', 'true')
    })
  })

  describe('Border Pulse Animation', () => {
    it('PERM-BLOCK-021: uses neutral border for safe tools (low/medium)', () => {
      const request = createLowDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      // Warm UI: neutral border instead of alarming blue pulse
      expect(block).toHaveClass('border-orion-border')
      expect(block).not.toHaveClass('animate-pulse-border-blue')
    })

    it('PERM-BLOCK-022: pulses red border for dangerous tools (high)', () => {
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      expect(block).toHaveClass('border-orion-error/40')
      expect(block).toHaveClass('shadow-[0_0_20px_-4px_rgba(155,44,44,0.15)]')
    })

    it('PERM-BLOCK-023: sets data-dangerous attribute for high danger', () => {
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      expect(block).toHaveAttribute('data-dangerous', 'true')
    })
  })

  describe('Response Handling', () => {
    it('PERM-BLOCK-024: calls onRespond with allowed=true on Allow click', async () => {
      const user = userEvent.setup()
      const onRespond = vi.fn()
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={onRespond} />)

      const allowButton = screen.getByTestId('permission-allow-button')
      await user.click(allowButton)

      expect(onRespond).toHaveBeenCalledWith({
        requestId: request.requestId,
        decision: 'allow',
        persistence: 'once',
      })
    })

    it('PERM-BLOCK-025: calls onRespond with allowed=false on Deny click', async () => {
      const user = userEvent.setup()
      const onRespond = vi.fn()
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={onRespond} />)

      const denyButton = screen.getByTestId('permission-deny-button')
      await user.click(denyButton)

      expect(onRespond).toHaveBeenCalledWith({
        requestId: request.requestId,
        decision: 'deny',
        persistence: 'once',
        message: 'User denied',
      })
    })

    it('PERM-BLOCK-026: disables UI after response', async () => {
      const user = userEvent.setup()
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const allowButton = screen.getByTestId('permission-allow-button')
      await user.click(allowButton)

      const block = screen.getByTestId('permission-block')
      expect(block).toHaveClass('opacity-60')
      expect(block).toHaveClass('pointer-events-none')
    })

    it('PERM-BLOCK-027: prevents double-submission', async () => {
      const user = userEvent.setup()
      const onRespond = vi.fn()
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={onRespond} />)

      const allowButton = screen.getByTestId('permission-allow-button')

      // Click twice rapidly
      await user.click(allowButton)
      await user.click(allowButton)

      expect(onRespond).toHaveBeenCalledTimes(1)
    })
  })

  describe('Reduced Motion Support', () => {
    it('PERM-BLOCK-028: applies motion-reduce:transition-none class', () => {
      const request = createMockPermissionRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      expect(block).toHaveClass('motion-reduce:transition-none')
    })

    it('PERM-BLOCK-029: applies motion-reduce:animate-none class', () => {
      const request = createMockPermissionRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByTestId('permission-block')
      expect(block).toHaveClass('motion-reduce:animate-none')
    })
  })

  describe('Accessibility', () => {
    it('PERM-BLOCK-030: has role="alertdialog" for permission requests', () => {
      const request = createMockPermissionRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByRole('alertdialog')
      expect(block).toBeInTheDocument()
    })

    it('PERM-BLOCK-031: has aria-labelledby pointing to header', () => {
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByRole('alertdialog')
      const headerId = block.getAttribute('aria-labelledby')
      expect(headerId).toBeTruthy()

      const header = document.getElementById(headerId!)
      expect(header).toBeInTheDocument()
      // Warm UI: friendlier text instead of alarming uppercase
      expect(header).toHaveTextContent('Permission request')
    })

    it('PERM-BLOCK-032: has aria-describedby pointing to content', () => {
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      const block = screen.getByRole('alertdialog')
      const contentId = block.getAttribute('aria-describedby')
      expect(contentId).toBeTruthy()

      const content = document.getElementById(contentId!)
      expect(content).toBeInTheDocument()
    })

    it('PERM-BLOCK-033: supports keyboard navigation (Enter/Space to toggle)', async () => {
      const user = userEvent.setup()
      const request = createLowDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      // Tab to the collapsed element to focus it
      await user.tab()

      // Press Enter to expand
      await user.keyboard('{Enter}')

      expect(screen.getByTestId('permission-expanded')).toBeInTheDocument()
    })

    it('PERM-BLOCK-034: traps focus within expanded block', async () => {
      const user = userEvent.setup()
      const request = createHighDangerRequest()
      render(<PermissionBlock request={request} onRespond={vi.fn()} />)

      // High danger starts expanded, tab through focusable elements.
      // Order: collapse toggle -> actions container -> deny -> allow once -> allow ▾ menu -> (cycle)
      // (The standalone ToolMemory "Manage rules" link + selector were consolidated
      //  into the Allow split-button menu, so they no longer appear in the tab order.)
      await user.tab()
      expect(screen.getByTestId('permission-collapse-toggle')).toHaveFocus()

      await user.tab()
      // Actions container has tabIndex={0}
      expect(screen.getByTestId('permission-actions')).toHaveFocus()

      await user.tab()
      expect(screen.getByTestId('permission-deny-button')).toHaveFocus()

      await user.tab()
      expect(screen.getByTestId('permission-allow-button')).toHaveFocus()

      await user.tab()
      expect(screen.getByTestId('permission-allow-menu-trigger')).toHaveFocus()

      // Tab should cycle back to first focusable element
      await user.tab()
      expect(screen.getByTestId('permission-collapse-toggle')).toHaveFocus()
    })
  })

  describe('Authoritative Access Persistence', () => {
    it('PERM-BLOCK-036: requests a project-scoped atomic always grant', async () => {
      const user = userEvent.setup()
      const request = createHighDangerRequest() // Starts expanded
      request.conversationId = 'conv_test123'
      request.projectPath = '/tmp/project'
      const onRespond = vi.fn()
      render(<PermissionBlock request={request} onRespond={onRespond} />)

      // Option B: "always allow" lives in the Allow split-button ▾ menu. Open it,
      // then choose "Always allow this tool" — a permanent, project-scoped grant.
      await user.click(screen.getByTestId('permission-allow-menu-trigger'))
      await user.click(screen.getByTestId('permission-allow-always-item'))

      expect(onRespond).toHaveBeenCalledWith({
        requestId: request.requestId,
        decision: 'allow',
        persistence: 'always',
        scope: { kind: 'project', projectPath: '/tmp/project' },
      })
    })

    it('keeps the request actionable when durable persistence fails', async () => {
      const user = userEvent.setup()
      const request = createHighDangerRequest()
      request.projectPath = '/tmp/project'
      const onRespond = vi.fn().mockRejectedValue(new Error('Database locked'))
      render(<PermissionBlock request={request} onRespond={onRespond} />)
      await user.click(screen.getByTestId('permission-allow-menu-trigger'))
      await user.click(screen.getByTestId('permission-allow-always-item'))
      expect(await screen.findByText(/Allow once instead/)).toBeInTheDocument()
      expect(screen.getByTestId('permission-allow-button')).not.toBeDisabled()
    })

    // Session-scoped allow, "Always deny", and "Always ask" were intentionally
    // removed from the inline card (finalized mockup Option B). Those controls now
    // live in Settings → Tool Permissions (allow / ask / block). The previous
    // PERM-BLOCK-037 (session scope), -038 (always deny), and -039 (always ask)
    // tests covered the removed ToolMemory dropdown and no longer apply.
  })
})

// ─── #587 Phase C2 (D2): a path prompt's durable answer names the grant target ─
describe('PermissionBlock — path grant target', () => {
  const pathRequest = () =>
    createMockPermissionRequest({
      toolName: 'pi-sandbox-write',
      projectPath: '/workspace/project',
      input: { filePath: '/Users/me/Pictures/out.png', reason: 'path outside the Sandboxed access roots' },
      dangerLevel: 'medium',
      resourceObligations: [
        {
          capability: 'write',
          presentedPath: '~/Pictures/out.png',
          resolvedPath: '/Users/me/Pictures/out.png',
          kind: 'file',
          scopes: ['once', 'project', 'global'],
          targets: ['file', 'directory'],
        },
      ],
    })

  it('"Always allow this folder" sends the project scope WITH target=directory', async () => {
    const user = userEvent.setup()
    const onRespond = vi.fn().mockResolvedValue(undefined)
    const request = pathRequest()
    render(<PermissionBlock request={request} onRespond={onRespond} />)
    await user.click(screen.getByTestId('permission-collapsed'))
    await user.click(screen.getByTestId('permission-allow-menu-trigger'))
    await user.click(screen.getByTestId('permission-allow-item-folder'))
    expect(onRespond).toHaveBeenCalledWith({
      requestId: request.requestId,
      decision: 'allow',
      persistence: 'always',
      scope: { kind: 'project', projectPath: '/workspace/project', target: 'directory' },
    })
  })

  it('"Always allow this folder everywhere" sends the global scope WITH target=directory', async () => {
    const user = userEvent.setup()
    const onRespond = vi.fn().mockResolvedValue(undefined)
    const request = pathRequest()
    render(<PermissionBlock request={request} onRespond={onRespond} />)
    await user.click(screen.getByTestId('permission-collapsed'))
    await user.click(screen.getByTestId('permission-allow-menu-trigger'))
    await user.click(screen.getByTestId('permission-allow-item-folder-global'))
    expect(onRespond).toHaveBeenCalledWith({
      requestId: request.requestId,
      decision: 'allow',
      persistence: 'always',
      scope: { kind: 'global', target: 'directory' },
    })
  })
})
