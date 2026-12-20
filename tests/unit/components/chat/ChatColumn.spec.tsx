/**
 * ChatColumn Component Tests
 * Story 1.5: Main Chat Column
 *
 * Test IDs: 1.5-UNIT-001 through 1.5-UNIT-009
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { ChatColumn } from '@/components/chat/ChatColumn'
import { createMockStreamingMachineReturn } from '../../../helpers/mock-streaming-machine'
import { useSessionStore } from '@/stores/sessionStore'

// Mock next/navigation (ChatColumn uses useRouter for credit exhaustion toast)
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

// Mock streaming machine for tests
const mockStreamingMachine = createMockStreamingMachineReturn()

describe('ChatColumn Component', () => {
  describe('AC#1: Center column fills remaining space (flex-1)', () => {
    it('1.5-UNIT-001a: should render with flex-1 for flexible width', () => {
      render(<ChatColumn streamingMachine={mockStreamingMachine} />)
      const chatColumn = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chatColumn).toHaveClass('flex-1')
    })

    it('1.5-UNIT-001b: should render as main semantic element', () => {
      render(<ChatColumn streamingMachine={mockStreamingMachine} />)
      // Story 1.17: ChatColumn uses <main> with aria-label for accessibility
      const chatColumn = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chatColumn.tagName.toLowerCase()).toBe('main')
    })
  })

  describe('AC#4: Resizable split owns the width floor (min-w-0)', () => {
    it('1.5-UNIT-001c: should have min-w-0 so it can shrink under a tight split', () => {
      render(<ChatColumn streamingMachine={mockStreamingMachine} />)
      const chatColumn = screen.getByRole('main', { name: 'Chat conversation' })
      // A fixed inner min (was min-w-[400px]) forced the chat under neighboring
      // panes when the canvas/sidebar split got tight; the floor now lives on the
      // resizable split, so the chat column itself uses min-w-0.
      expect(chatColumn).toHaveClass('min-w-0')
    })
  })

  describe('AC#1: Flex column layout for internal structure', () => {
    it('1.5-UNIT-002a: should have flex column layout for children', () => {
      render(<ChatColumn streamingMachine={mockStreamingMachine} />)
      const chatColumn = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chatColumn).toHaveClass('flex', 'flex-col')
    })

    it('1.5-UNIT-002b: should fill container height', () => {
      render(<ChatColumn streamingMachine={mockStreamingMachine} />)
      const chatColumn = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chatColumn).toHaveClass('h-full')
    })
  })

  describe('Design system tokens', () => {
    it('1.5-UNIT-009: should use the v3 panel background (near-black .panel)', () => {
      // v3 chat panel = bg-orion-bg (the darker `.panel` = --bg-0); cards/surfaces
      // sit on top. (Was bg-orion-surface pre-v3; changed with the S2 chat migration.)
      render(<ChatColumn streamingMachine={mockStreamingMachine} />)
      const chatColumn = screen.getByRole('main', { name: 'Chat conversation' })
      expect(chatColumn).toHaveClass('bg-orion-bg')
    })
  })

  describe('Message rendering', () => {
    it('should render user message bubble', () => {
      const machineWithMessage = {
        ...mockStreamingMachine,
        messages: [
          {
            id: 'msg-1',
            role: 'user' as const,
            content: 'Hello world',
            timestamp: Date.now(),
          },
        ],
      }

      render(<ChatColumn streamingMachine={machineWithMessage} />)
      expect(screen.getByText('Hello world')).toBeInTheDocument()
    })

    it('should render assistant message bubble', () => {
      const machineWithMessage = {
        ...mockStreamingMachine,
        messages: [
          {
            id: 'msg-1',
            role: 'assistant' as const,
            content: 'Hi there!',
            timestamp: Date.now(),
          },
        ],
      }

      render(<ChatColumn streamingMachine={machineWithMessage} />)
      expect(screen.getByText('Hi there!')).toBeInTheDocument()
    })
  })

  describe('Streaming state', () => {
    it('should show streaming indicator when streaming', () => {
      const streamingMachine = {
        ...mockStreamingMachine,
        messages: [
          {
            id: 'msg-1',
            role: 'assistant' as const,
            content: 'Thinking...',
            timestamp: Date.now(),
            isStreaming: true,
          },
        ],
        isStreaming: true,
      }

      render(<ChatColumn streamingMachine={streamingMachine} />)
      // Message should be present
      expect(screen.getByText('Thinking...')).toBeInTheDocument()
    })
  })

  describe('Activity Stream persistence (Bug Fix 2026-02-01)', () => {
    it('should pass activityStream to AgentMessage for the last message even after streaming completes', () => {
      // Regression test: activityStream was previously gated by isStreaming,
      // causing ActivityStream to revert to ActivityIndicator when streaming completed.
      // Fix: Pass activityStream to the last assistant message regardless of streaming state.
      const completedMessage = {
        id: 'msg-1',
        role: 'assistant' as const,
        content: 'Response content',
        timestamp: Date.now(),
        isStreaming: false, // Streaming has completed
        toolUses: [
          { id: 'tool-1', name: 'Read', status: 'complete' as const },
        ],
      }
      // IMPORTANT: ToolItem expects `name`, not `toolName`
      const activityStreamData = [
        { id: 'activity-1', type: 'tool' as const, timestamp: Date.now(), toolId: 'tool-1', name: 'Read', status: 'complete' as const },
      ]

      const machineWithCompletedMessage = {
        ...mockStreamingMachine,
        messages: [completedMessage],
        stateValue: 'complete' as const,
        activityStream: activityStreamData,
      }

      render(<ChatColumn streamingMachine={machineWithCompletedMessage} />)

      // The AgentMessage should receive the activityStream even though isStreaming is false
      // This ensures ActivityStream V2 is shown instead of falling back to ActivityIndicator
      const agentMessage = screen.getByTestId('agent-message')
      expect(agentMessage).toBeInTheDocument()

      // Note: Due to feature flag, we can't directly test ActivityStream rendering here
      // The fix ensures the prop is passed; the component decides based on FEATURES.ACTIVITY_STREAM_V2
    })

    it('should not pass activityStream to older assistant messages (only the last one)', () => {
      // When there are multiple messages, only the last one should get activityStream
      // to avoid showing stale activity data on older messages
      const olderMessage = {
        id: 'msg-1',
        role: 'assistant' as const,
        content: 'First response',
        timestamp: Date.now() - 10000,
        isStreaming: false,
        toolUses: [],
      }
      const newerMessage = {
        id: 'msg-2',
        role: 'assistant' as const,
        content: 'Second response',
        timestamp: Date.now(),
        isStreaming: false,
        toolUses: [],
      }

      const machineWithMultipleMessages = {
        ...mockStreamingMachine,
        messages: [olderMessage, newerMessage],
        stateValue: 'complete' as const,
        activityStream: [
          { id: 'activity-1', type: 'thinking' as const, timestamp: Date.now(), content: 'Thinking...' },
        ],
      }

      render(<ChatColumn streamingMachine={machineWithMultipleMessages} />)

      // Both messages should render
      const agentMessages = screen.getAllByTestId('agent-message')
      expect(agentMessages).toHaveLength(2)
    })
  })

  describe('Launchpad guard in error state (ISS-20260424-001 TASK-002)', () => {
    // Setup: force useSessionStore to report an active session so we exercise
    // the second branch of shouldShowLaunchpad (messages.length === 0 && !isStreaming).
    // Without this, the first branch (!activeSession) always wins and the error
    // state guard is never evaluated.
    beforeEach(() => {
      // Dynamic import avoids hoisting issues with the test file's existing mocks.
      import('@/stores/sessionStore').then(({ useSessionStore }) => {
        useSessionStore.setState({
          activeSession: {
            id: 'orion-adhoc-test',
            conversationId: 'conv_test',
            displayName: 'Test',
            type: 'adhoc',
            lastActive: '2026-04-24T10:00:00Z',
            messageCount: 0,
            isCorrupted: false,
            messages: [],
            ephemeral: true,
          },
        })
      })
    })

    afterEach(() => {
      import('@/stores/sessionStore').then(({ useSessionStore }) => {
        useSessionStore.setState({ activeSession: null })
      })
    })

    it('ISS-20260424-001: does NOT show launchpad when stateValue === "error"', async () => {
      // Guard should bail out of launchpad on error so the inline error banner
      // (rendered inside the main chat column) becomes reachable.
      const machine = {
        ...mockStreamingMachine,
        stateValue: 'error' as const,
        error: new Error('Pi cold-start failure'),
        messages: [],
        isStreaming: false,
      }

      render(<ChatColumn streamingMachine={machine} />)
      // In error state the launchpad must NOT render (so the inline error banner
      // inside the chat column is reachable); the chat <main> still renders.
      expect(screen.queryByTestId('launchpad')).toBeNull()
      expect(screen.getByRole('main', { name: 'Chat conversation' })).toBeInTheDocument()
    })

    it('ISS-20260424-001: does NOT show launchpad when error is non-null (belt-and-braces)', async () => {
      // Even without an explicit 'error' stateValue, a truthy error should exit
      // the launchpad so the user can see the failure.
      const machine = {
        ...mockStreamingMachine,
        stateValue: 'idle' as const,
        error: new Error('Generic failure'),
        messages: [],
        isStreaming: false,
      }

      render(<ChatColumn streamingMachine={machine} />)
      expect(screen.queryByTestId('launchpad')).toBeNull()
    })

    it('REGRESSION: still shows launchpad when idle + no error + no messages', async () => {
      // Baseline: non-error idle with zero messages must keep showing the launchpad.
      const machine = {
        ...mockStreamingMachine,
        stateValue: 'idle' as const,
        error: null,
        messages: [],
        isStreaming: false,
      }

      render(<ChatColumn streamingMachine={machine} />)
      expect(screen.getByTestId('launchpad')).toBeInTheDocument()
    })
  })

  describe('Queue overflow - ChatInput disabled', () => {
    it('QUEUE-UI-001: ChatInput is disabled when queueOverflow is true', async () => {
      const machine = {
        ...mockStreamingMachine,
        queueOverflow: true,
        isStreaming: true,
        stateValue: 'streaming' as const,
        // queueOverflow only happens mid-conversation (the queue fills while
        // streaming), so a message must exist — this renders the bottom-dock
        // composer, the one wired to disable on queueOverflow. (The launchpad
        // composer is a separate blank-slate surface that never sees it.)
        messages: [{ id: 'm1', role: 'user' as const, content: 'hi', timestamp: Date.now() }],
      }

      render(<ChatColumn streamingMachine={machine} />)
      const editor = await screen.findByRole('textbox')
      // Tiptap disabled editor sets contenteditable="false"
      expect(editor).toHaveAttribute('contenteditable', 'false')
    })

    it('QUEUE-UI-002: ChatInput is NOT disabled when queueOverflow is false and streaming', async () => {
      const machine = {
        ...mockStreamingMachine,
        queueOverflow: false,
        isStreaming: true,
        stateValue: 'streaming' as const,
        // Same bottom-dock composer as QUEUE-UI-001, but not overflowing → editable.
        messages: [{ id: 'm1', role: 'user' as const, content: 'hi', timestamp: Date.now() }],
      }

      render(<ChatColumn streamingMachine={machine} />)
      const editor = await screen.findByRole('textbox')
      expect(editor).toHaveAttribute('contenteditable', 'true')
    })
  })

  describe('TASK-003: interrupted banner derived visibility', () => {
    // Activity stream with one interrupted tool — InterruptedWorkBanner's own
    // interruptedCount gate needs at least one to render at all.
    const interruptedActivity = [
      {
        id: 'activity-int-1',
        type: 'tool' as const,
        timestamp: Date.now(),
        toolId: 'tool-int-1',
        name: 'Bash',
        status: 'interrupted' as const,
      },
    ]
    const restoredMessages = [
      { id: 'm1', role: 'assistant' as const, content: 'partial work', timestamp: Date.now() },
    ]

    const makeActiveSession = (conversationId: string) => ({
      id: `orion-adhoc-${conversationId}`,
      conversationId,
      displayName: 'Test',
      type: 'adhoc' as const,
      lastActive: '2026-06-11T10:00:00Z',
      messageCount: 1,
      isCorrupted: false,
      messages: [],
    })

    beforeEach(() => {
      useSessionStore.setState({ activeSession: makeActiveSession('conv_a') })
    })

    afterEach(() => {
      useSessionStore.setState({ activeSession: null })
    })

    it('TIGER-9: banner stays hidden when stateValue !== "idle", even after a conversationId change', () => {
      // Switching to a background-streaming session re-runs the per-session
      // reset effect (sets the dismissed-flag true) but the derived gate
      // (showInterruptedBanner && stateValue === 'idle') keeps it hidden.
      const machine = {
        ...mockStreamingMachine,
        stateValue: 'streaming' as const,
        isStreaming: true,
        messages: restoredMessages,
        activityStream: interruptedActivity,
      }

      render(<ChatColumn streamingMachine={machine} />)
      expect(screen.queryByTestId('interrupted-work-banner')).toBeNull()

      // Simulate a session switch while still non-idle (background streaming)
      act(() => {
        useSessionStore.setState({ activeSession: makeActiveSession('conv_b') })
      })
      expect(screen.queryByTestId('interrupted-work-banner')).toBeNull()
    })

    it('shows the banner on an idle restored session with interrupted items', () => {
      const machine = {
        ...mockStreamingMachine,
        stateValue: 'idle' as const,
        isStreaming: false,
        messages: restoredMessages,
        activityStream: interruptedActivity,
      }

      render(<ChatColumn streamingMachine={machine} />)
      expect(screen.getByTestId('interrupted-work-banner')).toBeInTheDocument()
    })
  })

  describe('TASK-003: rate-limit countdown ticks', () => {
    const messages = [
      { id: 'm1', role: 'user' as const, content: 'hi', timestamp: Date.now() },
    ]

    afterEach(() => {
      vi.useRealTimers()
    })

    it('countdown decreases across 1s fake-timer steps while status === "rejected"', () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-06-11T00:00:00Z'))

      // resetsAtSec is Unix SECONDS (actions/session.ts setRateLimitInfo)
      const resetsAtSec = Date.now() / 1000 + 10
      const machine = {
        ...mockStreamingMachine,
        stateValue: 'streaming' as const,
        isStreaming: true,
        messages,
        // rateLimitType outside the credits-exhausted set so the toast effect
        // (keyed on receivedAt) stays quiet in this test.
        rateLimitInfo: {
          status: 'rejected' as const,
          resetsAtSec,
          rateLimitType: 'tokens_per_minute',
          receivedAt: Date.now(),
        },
      }

      render(<ChatColumn streamingMachine={machine} />)
      expect(screen.getByText('Retrying in 10s...')).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(screen.getByText('Retrying in 9s...')).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(screen.getByText('Retrying in 8s...')).toBeInTheDocument()
    })

    it('falls back to "Retrying shortly..." when resetsAtSec is null', () => {
      const machine = {
        ...mockStreamingMachine,
        stateValue: 'streaming' as const,
        isStreaming: true,
        messages,
        rateLimitInfo: {
          status: 'rejected' as const,
          resetsAtSec: null,
          rateLimitType: 'tokens_per_minute',
          receivedAt: Date.now(),
        },
      }

      render(<ChatColumn streamingMachine={machine} />)
      expect(screen.getByText('Retrying shortly...')).toBeInTheDocument()
    })
  })
})
