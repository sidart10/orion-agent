/**
 * ChatColumn: pending "Thinking..." assistant bubble (PR #716)
 *
 * From the moment a message is sent until the first activity item streams in,
 * ChatColumn shows a "Thinking..." placeholder instead of a blank gap:
 *  - before the assistant message exists: a standalone pending AgentMessage
 *  - once the assistant message is streaming but nothing has arrived yet: that
 *    message renders the placeholder stream instead (no second bubble)
 * The placeholder yields to an error card and to an active question.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ChatColumn } from '@/components/chat/ChatColumn'
import type { UseStreamingMachineReturn } from '@/hooks/useStreamingMachineWrapper'
import type { ActiveQuestion } from '@/machines/streamingMachine'
import { createMockStreamingMachineReturn } from '../../../helpers/mock-streaming-machine'

// Mock next/navigation (ChatColumn uses useRouter for credit exhaustion toast)
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

const userMsg = { id: 'u1', role: 'user' as const, content: 'hello there', timestamp: 1 }

function machine(overrides: Partial<UseStreamingMachineReturn>): UseStreamingMachineReturn {
  return createMockStreamingMachineReturn({ messages: [userMsg], ...overrides })
}

const agentMessages = () => screen.queryAllByTestId('agent-message')
const thinkingLabels = () => screen.queryAllByText('Thinking...')

const pendingQuestion: ActiveQuestion = {
  requestId: 'req-1',
  conversationId: 'conv-1',
  questions: [
    {
      index: 0,
      question: 'Which option do you prefer?',
      header: 'Preference',
      options: [
        { value: 'a', label: 'Option A', description: 'First' },
        { value: 'b', label: 'Option B', description: 'Second' },
      ],
      multiSelect: false,
    },
  ],
  currentIndex: 0,
  answers: {},
  status: 'pending',
}

describe('ChatColumn pending Thinking bubble', () => {
  it('shows exactly one Thinking bubble right after send (no assistant message yet)', () => {
    render(<ChatColumn streamingMachine={machine({ isSending: true, stateValue: 'sending' })} />)

    expect(agentMessages()).toHaveLength(1)
    expect(thinkingLabels()).toHaveLength(1)
  })

  it('also shows it while streaming before the assistant message has started', () => {
    render(
      <ChatColumn streamingMachine={machine({ isStreaming: true, stateValue: 'streaming' })} />,
    )

    expect(agentMessages()).toHaveLength(1)
    expect(thinkingLabels()).toHaveLength(1)
  })

  it('does not double up once the assistant message starts streaming with nothing yet', () => {
    render(
      <ChatColumn
        streamingMachine={machine({
          isStreaming: true,
          stateValue: 'streaming',
          activityStream: [],
          messages: [
            userMsg,
            { id: 'a1', role: 'assistant', content: '', timestamp: 2, isStreaming: true },
          ],
        })}
      />,
    )

    // The streaming assistant message carries the placeholder itself; no
    // standalone pending bubble is added alongside it.
    expect(agentMessages()).toHaveLength(1)
    expect(thinkingLabels()).toHaveLength(1)
  })

  it('drops the placeholder once real activity has streamed in', () => {
    render(
      <ChatColumn
        streamingMachine={machine({
          isStreaming: true,
          stateValue: 'streaming',
          activityStream: [
            {
              id: 'act-1',
              type: 'tool',
              timestamp: 3,
              name: 'Read',
              status: 'running',
            },
          ],
          messages: [
            userMsg,
            { id: 'a1', role: 'assistant', content: '', timestamp: 2, isStreaming: true },
          ],
        })}
      />,
    )

    expect(agentMessages()).toHaveLength(1)
    expect(thinkingLabels()).toHaveLength(0)
  })

  it('clears the pending bubble when the turn errors', () => {
    render(
      <ChatColumn
        streamingMachine={machine({
          isSending: true,
          stateValue: 'error',
          error: new Error('boom'),
        })}
      />,
    )

    expect(screen.getByTestId('error-card')).toBeInTheDocument()
    expect(agentMessages()).toHaveLength(0)
    expect(thinkingLabels()).toHaveLength(0)
  })

  it('clears the pending bubble while a question is awaiting the user', () => {
    render(
      <ChatColumn
        streamingMachine={machine({
          isStreaming: true,
          stateValue: 'streaming',
          activeQuestion: pendingQuestion,
        })}
      />,
    )

    expect(screen.getByText('Which option do you prefer?')).toBeInTheDocument()
    expect(agentMessages()).toHaveLength(0)
    expect(thinkingLabels()).toHaveLength(0)
  })

  it('shows nothing pending when idle', () => {
    render(<ChatColumn streamingMachine={machine({})} />)

    expect(agentMessages()).toHaveLength(0)
    expect(thinkingLabels()).toHaveLength(0)
  })
})

describe('ChatColumn error card in-flight wiring', () => {
  it('offers Retry (not a stuck spinner) when a retry failed and nothing is in flight', () => {
    render(
      <ChatColumn
        streamingMachine={machine({
          stateValue: 'error',
          error: new Error('boom'),
          retryAttempt: 2,
        })}
      />,
    )

    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /Retrying/ })).not.toBeInTheDocument()
  })

  it('shows the Retrying spinner while the retry request is in flight', () => {
    render(
      <ChatColumn
        streamingMachine={machine({
          isSending: true,
          stateValue: 'sending',
          error: new Error('boom'),
          retryAttempt: 2,
        })}
      />,
    )

    expect(screen.getByRole('button', { name: /Retrying/ })).toBeDisabled()
  })
})
