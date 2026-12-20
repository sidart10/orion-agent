/**
 * BugReportModal Unit Tests
 *
 * Alpha Phase 1.1: In-app bug report form
 * Tests cover rendering, form interaction, submission flow, and error states.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BugReportModal } from '@/components/modals/BugReportModal'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// Mock Tauri invoke
const mockInvoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

// Mock Tauri app version
vi.mock('@tauri-apps/api/app', () => ({
  getVersion: vi.fn().mockResolvedValue('1.0.0-alpha'),
}))

// Mock Sentry
const mockGetScopeData = vi.fn().mockReturnValue({ breadcrumbs: [] })
vi.mock('@/lib/sentry', () => ({
  Sentry: {
    getIsolationScope: () => ({
      getScopeData: mockGetScopeData,
    }),
  },
}))

// Mock stores
const mockAuthUser = { uid: 'user-123', email: 'test@example.com', displayName: 'Test User', photoURL: null }
vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ user: mockAuthUser }),
}))

const mockActiveSession = { id: 'session-456', conversationId: 'conv-789', displayName: 'Test Session', type: 'ad-hoc', lastActive: new Date().toISOString(), messageCount: 5, messages: [] }
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ activeSession: mockActiveSession }),
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderModal(props: Partial<{ open: boolean; onOpenChange: (v: boolean) => void }> = {}) {
  const defaultProps = {
    open: true,
    onOpenChange: vi.fn(),
    ...props,
  }
  return { ...render(<BugReportModal {...defaultProps} />), onOpenChange: defaultProps.onOpenChange }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('BugReportModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // =========================================================================
  // Rendering
  // =========================================================================

  describe('Rendering', () => {
    it('renders the modal with title and description when open', () => {
      renderModal()
      expect(screen.getByTestId('bug-report-modal')).toBeInTheDocument()
      expect(screen.getByText('Report a Bug')).toBeInTheDocument()
      expect(screen.getByText(/Help us improve Orion/)).toBeInTheDocument()
    })

    it('does not render content when closed', () => {
      renderModal({ open: false })
      expect(screen.queryByTestId('bug-report-modal')).not.toBeInTheDocument()
    })

    it('renders all category buttons', () => {
      renderModal()
      expect(screen.getByTestId('bug-category-bug-crash')).toBeInTheDocument()
      expect(screen.getByTestId('bug-category-feature-not-working')).toBeInTheDocument()
      expect(screen.getByTestId('bug-category-suggestion')).toBeInTheDocument()
      expect(screen.getByTestId('bug-category-other')).toBeInTheDocument()
    })

    it('renders description textarea', () => {
      renderModal()
      expect(screen.getByTestId('bug-description-input')).toBeInTheDocument()
      expect(screen.getByPlaceholderText('Tell us what went wrong...')).toBeInTheDocument()
    })

    it('renders include debug info checkbox checked by default', () => {
      renderModal()
      const checkbox = screen.getByTestId('bug-include-debug') as HTMLInputElement
      expect(checkbox).toBeInTheDocument()
      expect(checkbox.checked).toBe(true)
    })

    it('renders Cancel and Submit buttons', () => {
      renderModal()
      expect(screen.getByText('Cancel')).toBeInTheDocument()
      expect(screen.getByText('Submit Report')).toBeInTheDocument()
    })

    it('shows character count as 0/2000 initially', () => {
      renderModal()
      expect(screen.getByText('0/2000')).toBeInTheDocument()
    })
  })

  // =========================================================================
  // Category Selection
  // =========================================================================

  describe('Category Selection', () => {
    it('selects Bug/crash by default', () => {
      renderModal()
      const bugButton = screen.getByTestId('bug-category-bug-crash')
      // Active category should have gold styling
      expect(bugButton.className).toContain('border-orion-gold')
    })

    it('changes category when clicking another option', async () => {
      renderModal()
      const suggestionButton = screen.getByTestId('bug-category-suggestion')
      await userEvent.click(suggestionButton)
      expect(suggestionButton.className).toContain('border-orion-gold')

      const bugButton = screen.getByTestId('bug-category-bug-crash')
      expect(bugButton.className).not.toContain('border-orion-gold')
    })
  })

  // =========================================================================
  // Form Validation
  // =========================================================================

  describe('Form Validation', () => {
    it('disables Submit button when description is empty', () => {
      renderModal()
      const submitButton = screen.getByText('Submit Report')
      expect(submitButton).toBeDisabled()
    })

    it('enables Submit button when description has content', async () => {
      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'Something broke')
      const submitButton = screen.getByText('Submit Report')
      expect(submitButton).not.toBeDisabled()
    })

    it('updates character count as user types', async () => {
      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'Hello')
      expect(screen.getByText('5/2000')).toBeInTheDocument()
    })
  })

  // =========================================================================
  // Submission
  // =========================================================================

  describe('Submission', () => {
    it('calls invoke with correct payload on submit', async () => {
      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'App crashes on startup')
      const submitButton = screen.getByText('Submit Report')
      await userEvent.click(submitButton)

      await waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('submit_bug_report', {
          payload: expect.objectContaining({
            category: 'Bug/crash',
            description: 'App crashes on startup',
            metadata: expect.objectContaining({
              appVersion: '1.0.0-alpha',
              uid: 'user-123',
              sessionId: 'session-456',
            }),
          }),
        })
      })
    })

    it('submits selected category correctly', async () => {
      renderModal()
      const suggestionButton = screen.getByTestId('bug-category-suggestion')
      await userEvent.click(suggestionButton)

      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'Add dark mode')

      const submitButton = screen.getByText('Submit Report')
      await userEvent.click(submitButton)

      await waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('submit_bug_report', {
          payload: expect.objectContaining({
            category: 'Suggestion',
            description: 'Add dark mode',
          }),
        })
      })
    })

    it('shows success message after submission', async () => {
      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'Bug description')
      const submitButton = screen.getByText('Submit Report')
      await userEvent.click(submitButton)

      await waitFor(() => {
        expect(screen.getByText(/Your report has been submitted/)).toBeInTheDocument()
      })
    })

    it('shows Submitting... text while submitting', async () => {
      // Make invoke hang
      mockInvoke.mockImplementation(() => new Promise(() => {}))

      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'Bug description')
      const submitButton = screen.getByText('Submit Report')
      await userEvent.click(submitButton)

      await waitFor(() => {
        expect(screen.getByText('Submitting...')).toBeInTheDocument()
      })
    })

    it('sends null metadata when debug info is unchecked', async () => {
      renderModal()
      const checkbox = screen.getByTestId('bug-include-debug')
      await userEvent.click(checkbox)

      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'No debug info please')

      const submitButton = screen.getByText('Submit Report')
      await userEvent.click(submitButton)

      await waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('submit_bug_report', {
          payload: expect.objectContaining({
            metadata: null,
          }),
        })
      })
    })

    it('trims description whitespace before submitting', async () => {
      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, '  trimmed  ')

      const submitButton = screen.getByText('Submit Report')
      await userEvent.click(submitButton)

      await waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('submit_bug_report', {
          payload: expect.objectContaining({
            description: 'trimmed',
          }),
        })
      })
    })
  })

  // =========================================================================
  // Error Handling
  // =========================================================================

  describe('Error Handling', () => {
    it('shows error message when submission fails', async () => {
      mockInvoke.mockRejectedValueOnce(new Error('Network error'))

      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'Bug description')
      const submitButton = screen.getByText('Submit Report')
      await userEvent.click(submitButton)

      await waitFor(() => {
        expect(screen.getByText('Network error')).toBeInTheDocument()
      })
    })

    it('shows fallback error for non-Error rejections', async () => {
      mockInvoke.mockRejectedValueOnce('string error')

      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'Bug description')
      const submitButton = screen.getByText('Submit Report')
      await userEvent.click(submitButton)

      await waitFor(() => {
        expect(screen.getByText('Failed to submit report. Please try again.')).toBeInTheDocument()
      })
    })
  })

  // =========================================================================
  // Form Reset
  // =========================================================================

  describe('Form Reset', () => {
    it('resets form state when modal reopens', async () => {
      const { rerender } = render(
        <BugReportModal open={true} onOpenChange={vi.fn()} />
      )

      // Type something
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'Some text')
      expect(textarea).toHaveValue('Some text')

      // Close and reopen
      rerender(<BugReportModal open={false} onOpenChange={vi.fn()} />)
      rerender(<BugReportModal open={true} onOpenChange={vi.fn()} />)

      const newTextarea = screen.getByTestId('bug-description-input')
      expect(newTextarea).toHaveValue('')
    })
  })

  // =========================================================================
  // Sentry Breadcrumbs
  // =========================================================================

  describe('Sentry Breadcrumbs', () => {
    it('includes error breadcrumbs in metadata when available', async () => {
      mockGetScopeData.mockReturnValue({
        breadcrumbs: [
          { category: 'error', message: 'TypeError: null ref', level: 'error' },
          { category: 'navigation', message: '/home', level: 'info' },
          { category: 'error', message: 'Failed to fetch', level: 'error' },
        ],
      })

      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'Bug with errors')
      const submitButton = screen.getByText('Submit Report')
      await userEvent.click(submitButton)

      await waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('submit_bug_report', {
          payload: expect.objectContaining({
            metadata: expect.objectContaining({
              lastErrors: ['TypeError: null ref', 'Failed to fetch'],
            }),
          }),
        })
      })
    })
  })

  // =========================================================================
  // Design Token Compliance
  // =========================================================================

  describe('Design Token Compliance', () => {
    it('uses orion design tokens for title', () => {
      renderModal()
      const title = screen.getByText('Report a Bug')
      expect(title.className).toContain('text-orion-fg')
    })

    it('uses orion design tokens for description', () => {
      renderModal()
      const desc = screen.getByText(/Help us improve Orion/)
      expect(desc.className).toContain('text-orion-fg-muted')
    })

    it('uses orion tokens for error messages', async () => {
      mockInvoke.mockRejectedValueOnce(new Error('fail'))

      renderModal()
      const textarea = screen.getByTestId('bug-description-input')
      await userEvent.type(textarea, 'text')
      await userEvent.click(screen.getByText('Submit Report'))

      await waitFor(() => {
        const errorMsg = screen.getByText('fail')
        expect(errorMsg.className).toContain('text-orion-error')
      })
    })
  })
})
