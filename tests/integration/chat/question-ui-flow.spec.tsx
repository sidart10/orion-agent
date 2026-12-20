/**
 * A2UI Question Surface Integration Flow Tests
 * Test IDs: QUI-001 to QUI-005
 *
 * Integration tests verifying the complete flow from
 * receiving a question event through ChatColumn rendering
 * the A2UIQuestionSurface, user interaction, and response callback.
 *
 * The A2UIQuestionSurface replaces the old AskUserQuestion component.
 * It uses A2UI runtime (surface-builder -> A2UIRenderer -> registered components).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { ChatColumn } from '@/components/chat/ChatColumn'
import type { UseStreamingMachineReturn } from '@/hooks/useStreamingMachineWrapper'
import type { ActiveQuestion } from '@/machines/streamingMachine'
import type { QuestionResponse } from '@/components/chat/activity-types'
import { createMockStreamingMachineReturn } from '../../helpers/mock-streaming-machine'

// Side-effect import: registers all A2UI component renderers with the registry
import '@a2ui-runtime/renderer/components'

// Mock next/navigation (ChatColumn uses useRouter)
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

// Mock useAgents — ChatColumn mounts AgentPrefixPill, which calls useAgents().
// The real hook hits a Tauri IPC (unavailable in jsdom) and its module-level
// cache can be poisoned across tests, throwing an unhandled error. A stable
// empty catalog keeps the AgentPrefixPill render deterministic.
vi.mock('@/hooks/useAgents', () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: async () => undefined,
  }),
}))

// Mock the session store. ChatColumn reads it both as a hook (useSessionStore())
// and statically (useSessionStore.getState()) — the mock must expose both.
vi.mock('@/stores/sessionStore', () => {
  const state = { activeSession: null }
  const useSessionStore = Object.assign(vi.fn(() => state), {
    getState: vi.fn(() => state),
  })
  return { useSessionStore }
})

/**
 * Creates a mock streaming machine return value with sensible defaults
 */
function createMockStreamingMachine(
  overrides: Partial<UseStreamingMachineReturn> = {}
): UseStreamingMachineReturn {
  return createMockStreamingMachineReturn({
    stateValue: 'streaming',
    messages: [
      { id: 'msg1', role: 'user', content: 'Hello', timestamp: Date.now() },
      { id: 'msg2', role: 'assistant', content: 'How can I help?', timestamp: Date.now() },
    ],
    isStreaming: true,
    ...overrides,
  })
}

/**
 * Creates a mock active question with default values
 */
function createMockActiveQuestion(
  overrides: Partial<ActiveQuestion> = {}
): ActiveQuestion {
  return {
    requestId: 'req-123',
    conversationId: 'conv-456',
    questions: [{
      index: 0,
      question: 'Which format do you prefer?',
      header: 'Output Format',
      options: [
        { value: 'json', label: 'JSON', description: 'Structured data' },
        { value: 'markdown', label: 'Markdown', description: 'Human readable' },
        { value: 'plain', label: 'Plain text' },
      ],
      multiSelect: false,
    }],
    currentIndex: 0,
    answers: {},
    status: 'pending',
    ...overrides,
  }
}

describe('A2UI Question Surface Integration Flow', () => {
  let user: ReturnType<typeof userEvent.setup>

  beforeEach(() => {
    vi.clearAllMocks()
    user = userEvent.setup()

    // Ensure matchMedia mock is available (setup.tsx provides it, but restore can clear it)
    if (!window.matchMedia || typeof window.matchMedia !== 'function') {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: vi.fn().mockImplementation((query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })),
      })
    }
  })

  afterEach(() => {
    // Don't restore all mocks - it can break window.matchMedia
    // vi.restoreAllMocks()
  })

  /**
   * QUI-001: Full flow from event to UI to response (single-select)
   *
   * Tests the complete integration through ChatColumn:
   * 1. activeQuestion populated -> A2UIQuestionSurface renders
   * 2. User sees correct question text and all options
   * 3. User selects an option (single-select selects only — no auto-submit)
   * 4. User clicks Submit; respondToQuestion is called with correct payload
   */
  it('QUI-001: full flow from event to UI to response', async () => {
    const mockRespondToQuestion = vi.fn().mockResolvedValue(undefined)
    const activeQuestion = createMockActiveQuestion()

    const streamingMachine = createMockStreamingMachine({
      activeQuestion,
      respondToQuestion: mockRespondToQuestion,
    })

    render(<ChatColumn streamingMachine={streamingMachine} />)

    // Assert: A2UIQuestionSurface appears with correct question text
    expect(screen.getByText('Which format do you prefer?')).toBeInTheDocument()

    // Assert: All options are displayed via A2UI ChoicePicker (role="radio" in single-select)
    expect(screen.getByText('JSON')).toBeInTheDocument()
    expect(screen.getByText('Markdown')).toBeInTheDocument()
    expect(screen.getByText('Plain text')).toBeInTheDocument()

    // Act: Click the JSON option label — single-select selects only (no auto-submit)
    const jsonOption = screen.getByText('JSON')
    fireEvent.click(jsonOption)
    expect(mockRespondToQuestion).not.toHaveBeenCalled()

    // Act: Click Submit to confirm the selection
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))

    // Assert: respondToQuestion was called with correct payload
    await waitFor(() => {
      expect(mockRespondToQuestion).toHaveBeenCalledTimes(1)
      expect(mockRespondToQuestion).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req-123',
          selectedValues: ['json'],
        })
      )
    })
  })

  /**
   * QUI-002: Multi-select flow
   *
   * Tests multi-select question behavior via A2UI ChoicePicker:
   * 1. Question with multiSelect: true renders checkboxes (role="checkbox")
   * 2. Clicking options toggles them without auto-submitting
   * 3. User clicks Submit button (rendered by surface-builder)
   * 4. All selected values are included in response
   */
  it('QUI-002: multi-select flow', async () => {
    const mockRespondToQuestion = vi.fn().mockResolvedValue(undefined)

    const multiSelectQuestion = createMockActiveQuestion({
      questions: [{
        index: 0,
        question: 'Which features should be enabled?',
        header: 'Feature Selection',
        options: [
          { value: 'auth', label: 'Authentication' },
          { value: 'cache', label: 'Caching' },
          { value: 'logging', label: 'Logging' },
        ],
        multiSelect: true,
      }],
    })

    const streamingMachine = createMockStreamingMachine({
      activeQuestion: multiSelectQuestion,
      respondToQuestion: mockRespondToQuestion,
    })

    render(<ChatColumn streamingMachine={streamingMachine} />)

    // Assert: Question is displayed
    expect(screen.getByText('Which features should be enabled?')).toBeInTheDocument()

    // Act: Select multiple options by clicking their labels
    const authOption = screen.getByText('Authentication')
    const loggingOption = screen.getByText('Logging')

    fireEvent.click(authOption)
    fireEvent.click(loggingOption)

    // Assert: Selections toggled (no auto-submit for multi-select)
    expect(mockRespondToQuestion).not.toHaveBeenCalled()

    // Assert: Submit button is visible (rendered by surface-builder; label "Submit")
    const submitButton = screen.getByRole('button', { name: /submit/i })
    expect(submitButton).toBeInTheDocument()

    // Act: Click Submit button — resolves selections from A2UI state
    fireEvent.click(submitButton)

    // Assert: respondToQuestion called with all selected values
    await waitFor(() => {
      expect(mockRespondToQuestion).toHaveBeenCalledTimes(1)
      expect(mockRespondToQuestion).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req-123',
          selectedValues: expect.arrayContaining(['auth', 'logging']),
        })
      )
    })

    // Verify exactly 2 values were selected
    const callArgs = mockRespondToQuestion.mock.calls[0][0] as QuestionResponse
    expect(callArgs.selectedValues).toHaveLength(2)
  })

  /**
   * QUI-003: Custom input flow
   *
   * Tests the "Something else" custom input (A2UI TextField):
   * 1. The TextField with label "Something else" is always visible
   * 2. User types a custom value into the input
   * 3. The input is a controlled component reflecting state at /customValue
   * 4. User clicks Skip (custom text bypasses predefined options)
   * 5. respondToQuestion is called with skipped: true
   */
  it('QUI-003: custom input flow', async () => {
    const mockRespondToQuestion = vi.fn().mockResolvedValue(undefined)
    const activeQuestion = createMockActiveQuestion()

    const streamingMachine = createMockStreamingMachine({
      activeQuestion,
      respondToQuestion: mockRespondToQuestion,
    })

    render(<ChatColumn streamingMachine={streamingMachine} />)

    // Assert: "Something else" TextField is rendered (placeholder text, pencil-icon row)
    const customInput = screen.getByRole('textbox')
    expect(customInput).toBeInTheDocument()
    expect(customInput).toHaveAttribute('placeholder', 'Something else')

    // Act: Type a custom value into the text field
    await user.type(customInput, 'CSV format')

    // Assert: Input value is updated (controlled component bound to /customValue state)
    expect(customInput).toHaveValue('CSV format')

    // Act: Click the Skip button rendered by the A2UI surface
    // (In single-select mode with custom text, the user skips predefined options)
    const skipButtons = screen.getAllByText('Skip')
    // The surface-builder adds a Skip button in the component list
    fireEvent.click(skipButtons[skipButtons.length - 1])

    // Assert: respondToQuestion called with skipped flag
    await waitFor(() => {
      expect(mockRespondToQuestion).toHaveBeenCalledTimes(1)
      expect(mockRespondToQuestion).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req-123',
          selectedValues: [],
          skipped: true,
        })
      )
    })
  })

  /**
   * QUI-004: Keyboard navigation
   *
   * Tests keyboard accessibility via A2UI ChoicePicker:
   * 1. ChoicePicker renders role="radiogroup" with role="radio" children
   * 2. Arrow down/up navigates focus between options
   * 3. Enter selects the focused option (no auto-submit); Submit confirms
   */
  it('QUI-004: keyboard navigation', async () => {
    const mockRespondToQuestion = vi.fn().mockResolvedValue(undefined)
    const activeQuestion = createMockActiveQuestion()

    const streamingMachine = createMockStreamingMachine({
      activeQuestion,
      respondToQuestion: mockRespondToQuestion,
    })

    render(<ChatColumn streamingMachine={streamingMachine} />)

    // Find the ChoicePicker radiogroup container
    const radiogroup = screen.getByRole('radiogroup')

    // Get all radio options within the group
    const options = within(radiogroup).getAllByRole('radio')
    expect(options).toHaveLength(3)

    // Focus first option
    options[0].focus()
    expect(document.activeElement).toBe(options[0])

    // Act: Arrow Down moves focus to second option (Markdown)
    fireEvent.keyDown(radiogroup, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(options[1])

    // Act: Arrow Down moves focus to third option (Plain text)
    fireEvent.keyDown(radiogroup, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(options[2])

    // Act: Arrow Up moves focus back to second option (Markdown)
    fireEvent.keyDown(radiogroup, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(options[1])

    // Act: Enter selects the focused option (Markdown, value='markdown') — no submit
    fireEvent.keyDown(radiogroup, { key: 'Enter' })
    expect(mockRespondToQuestion).not.toHaveBeenCalled()

    // Act: Click Submit to confirm the keyboard-selected option
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))

    // Assert: Markdown option was submitted
    await waitFor(() => {
      expect(mockRespondToQuestion).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req-123',
          selectedValues: ['markdown'],
        })
      )
    })
  })

  /**
   * QUI-005: Skip via Escape
   *
   * Tests the global Escape key handler:
   * 1. Question is displayed via A2UIQuestionSurface
   * 2. User presses Escape (global window keydown listener in component)
   * 3. respondToQuestion is called with skipped: true
   */
  it('QUI-005: skip via Escape', async () => {
    const mockRespondToQuestion = vi.fn().mockResolvedValue(undefined)
    const activeQuestion = createMockActiveQuestion()

    const streamingMachine = createMockStreamingMachine({
      activeQuestion,
      respondToQuestion: mockRespondToQuestion,
    })

    render(<ChatColumn streamingMachine={streamingMachine} />)

    // Assert: Question is displayed
    expect(screen.getByText('Which format do you prefer?')).toBeInTheDocument()

    // Act: Press Escape to skip — fires via global window keydown listener
    fireEvent.keyDown(window, { key: 'Escape' })

    // Assert: respondToQuestion called with skipped flag
    await waitFor(() => {
      expect(mockRespondToQuestion).toHaveBeenCalledTimes(1)
      expect(mockRespondToQuestion).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req-123',
          selectedValues: [],
          skipped: true,
        })
      )
    })
  })
})
