/**
 * ChatColumn Question Rendering Tests
 * Phase 2: AskUserQuestion UI Wiring
 *
 * Test IDs: CC-Q-001 through CC-Q-006
 * Tests the integration of AskUserQuestion into ChatColumn
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ChatColumn } from '@/components/chat/ChatColumn'
import type { UseStreamingMachineReturn } from '@/hooks/useStreamingMachineWrapper'
import type { ActiveQuestion } from '@/machines/streamingMachine'
import type { QuestionResponse } from '@/components/chat/activity-types'
import { createMockStreamingMachineReturn } from '../../../helpers/mock-streaming-machine'

// Mock next/navigation (ChatColumn uses useRouter for credit exhaustion toast)
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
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

// Helper to create mock streaming machine (delegates to shared factory)
function createMockStreamingMachine(
  overrides: Partial<UseStreamingMachineReturn> = {}
): UseStreamingMachineReturn {
  return createMockStreamingMachineReturn(overrides)
}

// Helper to create a mock active question
function createMockActiveQuestion(
  overrides: Partial<ActiveQuestion> = {}
): ActiveQuestion {
  return {
    requestId: 'req-123',
    conversationId: 'conv-456',
    questions: [
      {
        index: 0,
        question: 'Which option do you prefer?',
        header: 'Preference',
        options: [
          { value: 'opt-a', label: 'Option A', description: 'First choice' },
          { value: 'opt-b', label: 'Option B', description: 'Second choice' },
        ],
        multiSelect: false,
      },
    ],
    currentIndex: 0,
    answers: {},
    status: 'pending',
    ...overrides,
  }
}

describe('ChatColumn Question Rendering', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('when activeQuestion is present', () => {
    it('CC-Q-001: renders AskUserQuestion component', () => {
      const activeQuestion = createMockActiveQuestion()
      const streamingMachine = createMockStreamingMachine({
        activeQuestion,
        messages: [
          {
            id: 'msg-1',
            role: 'assistant',
            content: 'I have a question for you.',
            timestamp: Date.now(),
          },
        ],
      })

      render(<ChatColumn streamingMachine={streamingMachine} />)

      // AskUserQuestion should be rendered with the question text
      expect(screen.getByText('Which option do you prefer?')).toBeInTheDocument()
    })

    it('CC-Q-002: passes question data to AskUserQuestion', () => {
      const activeQuestion = createMockActiveQuestion()
      const streamingMachine = createMockStreamingMachine({
        activeQuestion,
        messages: [
          {
            id: 'msg-1',
            role: 'assistant',
            content: 'I have a question for you.',
            timestamp: Date.now(),
          },
        ],
      })

      render(<ChatColumn streamingMachine={streamingMachine} />)

      // Check that options are rendered
      expect(screen.getByText('Option A')).toBeInTheDocument()
      expect(screen.getByText('Option B')).toBeInTheDocument()
      // Note: Category badge removed per design - only shown in completed state
    })

    it('CC-Q-003: renders AskUserQuestion after agent message', () => {
      const activeQuestion = createMockActiveQuestion()
      const streamingMachine = createMockStreamingMachine({
        activeQuestion,
        messages: [
          {
            id: 'msg-1',
            role: 'user',
            content: 'Help me choose',
            timestamp: Date.now() - 1000,
          },
          {
            id: 'msg-2',
            role: 'assistant',
            content: 'Let me ask you a question.',
            timestamp: Date.now(),
          },
        ],
      })

      render(<ChatColumn streamingMachine={streamingMachine} />)

      // Both the message and question should be visible
      expect(screen.getByText('Let me ask you a question.')).toBeInTheDocument()
      expect(screen.getByText('Which option do you prefer?')).toBeInTheDocument()
    })
  })

  describe('when activeQuestion is null', () => {
    it('CC-Q-004: does not render AskUserQuestion', () => {
      const streamingMachine = createMockStreamingMachine({
        activeQuestion: null,
        messages: [
          {
            id: 'msg-1',
            role: 'assistant',
            content: 'Just a normal response.',
            timestamp: Date.now(),
          },
        ],
      })

      render(<ChatColumn streamingMachine={streamingMachine} />)

      // Message should be visible
      expect(screen.getByText('Just a normal response.')).toBeInTheDocument()
      // But no question UI elements
      expect(screen.queryByText('Which option do you prefer?')).not.toBeInTheDocument()
      expect(screen.queryByText('Option A')).not.toBeInTheDocument()
    })
  })

  describe('question response handling', () => {
    it('CC-Q-005: calls respondToQuestion on option select', async () => {
      const mockRespondToQuestion = vi.fn().mockResolvedValue(undefined)
      const activeQuestion = createMockActiveQuestion()
      const streamingMachine = createMockStreamingMachine({
        activeQuestion,
        respondToQuestion: mockRespondToQuestion,
        messages: [
          {
            id: 'msg-1',
            role: 'assistant',
            content: 'I have a question.',
            timestamp: Date.now(),
          },
        ],
      })

      render(<ChatColumn streamingMachine={streamingMachine} />)

      // Select Option A — single-select selects only (no auto-submit)
      const optionA = screen.getByText('Option A')
      fireEvent.click(optionA)
      expect(mockRespondToQuestion).not.toHaveBeenCalled()

      // Click Submit to confirm the selection
      fireEvent.click(screen.getByRole('button', { name: /submit/i }))

      // Wait for the response to be called with the selected value
      await waitFor(() => {
        expect(mockRespondToQuestion).toHaveBeenCalledWith(
          expect.objectContaining({
            requestId: 'req-123',
            selectedValues: ['opt-a'],
          })
        )
      })
    })

    it('CC-Q-006: calls respondToQuestion with skip on Escape', async () => {
      const mockRespondToQuestion = vi.fn().mockResolvedValue(undefined)
      const activeQuestion = createMockActiveQuestion()
      const streamingMachine = createMockStreamingMachine({
        activeQuestion,
        respondToQuestion: mockRespondToQuestion,
        messages: [
          {
            id: 'msg-1',
            role: 'assistant',
            content: 'I have a question.',
            timestamp: Date.now(),
          },
        ],
      })

      render(<ChatColumn streamingMachine={streamingMachine} />)

      // Press Escape key to skip
      fireEvent.keyDown(document, { key: 'Escape' })

      // Wait for the skip response
      await waitFor(() => {
        expect(mockRespondToQuestion).toHaveBeenCalledWith(
          expect.objectContaining({
            requestId: 'req-123',
            skipped: true,
          })
        )
      })
    })
  })
})
