/**
 * SignOutConfirmDialog Tests
 * Vault System v1 -- Phase 13: Sign-Out Confirmation Dialog
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SignOutConfirmDialog } from '@/components/auth/SignOutConfirmDialog'

// Mock authStore
const signOutMock = vi.fn().mockResolvedValue(undefined)

vi.mock('@/stores/authStore', () => {
  return {
    useAuthStore: Object.assign(
      (selector: (s: { signOut: typeof signOutMock; user: { email: string } }) => unknown) =>
        selector({ signOut: signOutMock, user: { email: 'test@orion.app' } }),
      {
        getState: () => ({
          signOut: signOutMock,
          user: { email: 'test@orion.app' },
        }),
        setState: vi.fn(),
        subscribe: vi.fn(),
      }
    ),
  }
})

describe('SignOutConfirmDialog', () => {
  let mockOnOpenChange: (open: boolean) => void

  beforeEach(() => {
    mockOnOpenChange = vi.fn()
    vi.clearAllMocks()
  })

  it('renders nothing when open is false', () => {
    const { container } = render(
      <SignOutConfirmDialog open={false} onOpenChange={mockOnOpenChange} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('renders dialog when open is true', { timeout: 15000 }, () => {
    render(
      <SignOutConfirmDialog open={true} onOpenChange={mockOnOpenChange} />
    )
    // h2 heading "Sign Out" exists
    const headings = screen.getAllByText('Sign Out')
    expect(headings.length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('test@orion.app')).toBeDefined()
    expect(screen.getByText(/vault stays on this device/i)).toBeDefined()
  })

  it('shows Cancel and Sign Out buttons', () => {
    render(
      <SignOutConfirmDialog open={true} onOpenChange={mockOnOpenChange} />
    )
    expect(screen.getByText('Cancel')).toBeDefined()
    // "Sign Out" appears as h2 heading AND as button text
    const signOutElements = screen.getAllByText('Sign Out')
    expect(signOutElements.length).toBeGreaterThanOrEqual(2) // heading + button
  })

  it('calls onOpenChange(false) when Cancel is clicked', () => {
    render(
      <SignOutConfirmDialog open={true} onOpenChange={mockOnOpenChange} />
    )
    fireEvent.click(screen.getByText('Cancel'))
    expect(mockOnOpenChange).toHaveBeenCalledWith(false)
  })

  it('calls signOut when Sign Out button is clicked', async () => {
    render(
      <SignOutConfirmDialog open={true} onOpenChange={mockOnOpenChange} />
    )
    // Click the Sign Out button (find button element, not the h2 heading)
    const buttons = screen.getAllByText('Sign Out')
    const signOutButton = buttons.find(el => el.closest('button'))
    expect(signOutButton).toBeDefined()
    fireEvent.click(signOutButton!)
    await waitFor(() => {
      expect(signOutMock).toHaveBeenCalled()
    })
  })

  // jsdom cannot propagate Radix Dialog overlay click -> onOpenChange.
  // Cancel button test above verifies onOpenChange wiring.
  // Test with Playwright E2E instead.
  it.skip('calls onOpenChange when backdrop overlay is clicked (jsdom limitation)', () => {
    // Radix Dialog overlay click is an integration-level concern.
  })
})
