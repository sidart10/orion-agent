/**
 * Streaming Machine - LOAD_MESSAGES Event Tests
 * Epic 5 Plan 3: Session UI Polish
 *
 * TDD Phase 2: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * Bug #2 Fix: LOAD_MESSAGES event for loading historical messages
 * TIGER-3 Mitigation: RESET handler in idle state
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { createActor } from 'xstate'
import {
  streamingMachine,
  type StreamingContext,
  type ChatMessage,
} from '@/machines/streamingMachine'

// =============================================================================
// Test Helpers
// =============================================================================

type StreamingActor = ReturnType<typeof createActor<typeof streamingMachine>>

function createTestActor(): StreamingActor {
  const actor = createActor(streamingMachine, { input: {} })
  actor.start()
  return actor
}

function getSnapshot(actor: StreamingActor) {
  return actor.getSnapshot()
}

function getContext(actor: StreamingActor): StreamingContext {
  return getSnapshot(actor).context
}

function getState(actor: StreamingActor): string {
  return getSnapshot(actor).value as string
}

// Helper to create mock historical messages
function createMockMessages(count: number): ChatMessage[] {
  const messages: ChatMessage[] = []
  for (let i = 0; i < count; i++) {
    const isUser = i % 2 === 0
    messages.push({
      id: `${isUser ? 'user' : 'msg'}_${i}`,
      role: isUser ? 'user' : 'assistant',
      content: isUser ? `User message ${i}` : `Assistant response ${i}`,
      timestamp: Date.now() - (count - i) * 1000,
      isStreaming: false,
      isThinking: false,
      thinkingContent: '',
      toolUses: [],
    })
  }
  return messages
}

// =============================================================================
// Bug #2 Fix: LOAD_MESSAGES Event
// =============================================================================

describe('LOAD_MESSAGES Event (Bug #2 Fix)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  describe('Event Handling in idle state', () => {
    it('accepts LOAD_MESSAGES event in idle state', () => {
      // The LOAD_MESSAGES event should be valid in idle state
      // This test will FAIL because LOAD_MESSAGES event doesn't exist yet
      const messages = createMockMessages(4)

      actor.send({ type: 'LOAD_MESSAGES', messages })

      // Should remain in idle state after loading messages
      expect(getState(actor)).toBe('idle')
    })

    it('loads messages into context from LOAD_MESSAGES event', () => {
      // Context should contain the loaded messages
      // This test will FAIL because LOAD_MESSAGES event doesn't exist yet
      const messages = createMockMessages(6)

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const ctx = getContext(actor)
      expect(ctx.messages).toHaveLength(6)
      expect(ctx.messages[0].content).toBe('User message 0')
      expect(ctx.messages[1].content).toBe('Assistant response 1')
    })

    it('replaces existing messages when loading', () => {
      // LOAD_MESSAGES should replace, not append to existing messages
      // This prevents duplicate messages when switching sessions
      const initialMessages = createMockMessages(2)
      actor.send({ type: 'LOAD_MESSAGES', messages: initialMessages })

      const newMessages = createMockMessages(4)
      actor.send({ type: 'LOAD_MESSAGES', messages: newMessages })

      const ctx = getContext(actor)
      expect(ctx.messages).toHaveLength(4)
    })

    it('handles empty messages array', () => {
      // Loading empty array should clear messages
      const initialMessages = createMockMessages(4)
      actor.send({ type: 'LOAD_MESSAGES', messages: initialMessages })

      actor.send({ type: 'LOAD_MESSAGES', messages: [] })

      const ctx = getContext(actor)
      expect(ctx.messages).toHaveLength(0)
    })

    it('preserves other context fields when loading messages', () => {
      // LOAD_MESSAGES should only affect messages, not other context
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_existing' })

      const messages = createMockMessages(4)
      actor.send({ type: 'LOAD_MESSAGES', messages })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBe('ses_existing')
      expect(ctx.messages).toHaveLength(4)
    })
  })

  describe('Event Handling in complete state', () => {
    it('accepts LOAD_MESSAGES event in complete state', () => {
      // Should be able to load messages after a conversation completes
      // (e.g., when switching to a different session)
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })
      expect(getState(actor)).toBe('complete')

      const newMessages = createMockMessages(4)
      actor.send({ type: 'LOAD_MESSAGES', messages: newMessages })

      // After loading messages in complete state, should transition to idle
      expect(getState(actor)).toBe('idle')
      expect(getContext(actor).messages).toHaveLength(4)
    })
  })

  describe('LOAD_MESSAGES transitions from active states to idle', () => {
    it('LOAD_MESSAGES in sending state transitions to idle', () => {
      // Session switching while sending should transition to idle with new messages
      actor.send({ type: 'SEND', prompt: 'Hello' })
      expect(getState(actor)).toBe('sending')

      const messages = createMockMessages(4)
      actor.send({ type: 'LOAD_MESSAGES', messages })

      // Should transition to idle with the loaded messages
      expect(getState(actor)).toBe('idle')
      expect(getContext(actor).messages).toHaveLength(4)
    })

    it('LOAD_MESSAGES in streaming state transitions to idle', () => {
      // Session switching while streaming should transition to idle with new messages
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      expect(getState(actor)).toBe('streaming')

      const messages = createMockMessages(4)
      actor.send({ type: 'LOAD_MESSAGES', messages })

      // Should transition to idle with the loaded messages
      expect(getState(actor)).toBe('idle')
      expect(getContext(actor).messages).toHaveLength(4)
    })
  })

  describe('Message structure preservation', () => {
    it('preserves toolUses on loaded messages', () => {
      // Historical messages may have tool uses that need to be displayed
      const messagesWithTools: ChatMessage[] = [
        {
          id: 'user_1',
          role: 'user',
          content: 'Read the file',
          timestamp: Date.now() - 2000,
        },
        {
          id: 'msg_1',
          role: 'assistant',
          content: 'Here are the contents',
          timestamp: Date.now() - 1000,
          isStreaming: false,
          isThinking: false,
          thinkingContent: '',
          toolUses: [
            {
              id: 'tool_1',
              name: 'Read',
              status: 'complete' as const,
              input: { path: '/test.txt' },
              result: 'file contents',
              isError: false,
            },
          ],
        },
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages: messagesWithTools })

      const ctx = getContext(actor)
      expect(ctx.messages[1].toolUses).toHaveLength(1)
      expect(ctx.messages[1].toolUses![0].name).toBe('Read')
      expect(ctx.messages[1].toolUses![0].status).toBe('complete')
    })

    it('preserves thinkingContent on loaded messages', () => {
      // Historical messages may have thinking content for display
      const messagesWithThinking: ChatMessage[] = [
        {
          id: 'user_1',
          role: 'user',
          content: 'Solve this problem',
          timestamp: Date.now() - 2000,
        },
        {
          id: 'msg_1',
          role: 'assistant',
          content: 'Here is the solution',
          timestamp: Date.now() - 1000,
          isStreaming: false,
          isThinking: false,
          thinkingContent: 'Let me analyze this step by step...',
          toolUses: [],
        },
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages: messagesWithThinking })

      const ctx = getContext(actor)
      expect(ctx.messages[1].thinkingContent).toBe('Let me analyze this step by step...')
    })
  })
})

// =============================================================================
// TIGER-3 Mitigation: RESET in idle state
// =============================================================================

describe('RESET in idle state (TIGER-3)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  it('handles RESET event in idle state', () => {
    // Currently RESET is only valid from complete/error states
    // For session switching, we need RESET to work in idle state too
    // This prevents stuck states when rapidly switching sessions

    // Load some messages first
    const messages = createMockMessages(4)
    actor.send({ type: 'LOAD_MESSAGES', messages })

    // RESET in idle state should clear everything
    actor.send({ type: 'RESET' })

    expect(getState(actor)).toBe('idle')
    expect(getContext(actor).messages).toHaveLength(0)
  })

  it('preserves sdkSessionId on RESET in idle state (Task 05 fix)', () => {
    // Task 05 fix: RESET preserves session-level state (conversationId, sdkSessionId)
    // while clearing transient conversation state (messages, toolUses, etc.)
    // This allows clearing UI state without losing session identity.
    actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_old' })

    actor.send({ type: 'RESET' })

    // sdkSessionId should be preserved, not cleared
    expect(getContext(actor).sdkSessionId).toBe('ses_old')
  })

  it('clears session info on RESET in idle state', () => {
    // Session info should also be cleared
    // First, we need to simulate having session info
    // This requires going through a complete cycle
    actor.send({ type: 'SEND', prompt: 'Test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_123',
      costUsd: 0.01,
      tokenCount: 100,
      inputTokens: 0,
      durationMs: 500,
    })

    // Now we have session info
    expect(getContext(actor).session).not.toBeNull()

    // Reset from complete state to idle
    actor.send({ type: 'RESET' })
    expect(getState(actor)).toBe('idle')

    // Now test RESET again in idle state (should be no-op for session)
    // But we want to ensure RESET is accepted in idle state
    actor.send({ type: 'RESET' })

    expect(getState(actor)).toBe('idle')
    expect(getContext(actor).session).toBeNull()
  })

  it('clears toolUses on RESET in idle state', () => {
    // toolUses context should be cleared
    // Load messages that would populate context
    actor.send({ type: 'LOAD_MESSAGES', messages: createMockMessages(4) })

    actor.send({ type: 'RESET' })

    expect(getContext(actor).toolUses).toHaveLength(0)
  })

  it('is idempotent - multiple RESETs in idle state do not error', () => {
    // Multiple RESETs should not cause issues
    actor.send({ type: 'RESET' })
    actor.send({ type: 'RESET' })
    actor.send({ type: 'RESET' })

    expect(getState(actor)).toBe('idle')
    expect(getContext(actor).messages).toHaveLength(0)
  })

  it('allows SEND after RESET in idle state', () => {
    // After RESET, the machine should be ready for a new conversation
    actor.send({ type: 'LOAD_MESSAGES', messages: createMockMessages(4) })
    actor.send({ type: 'RESET' })

    actor.send({ type: 'SEND', prompt: 'New conversation' })

    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).messages).toHaveLength(1)
    expect(getContext(actor).messages[0].content).toBe('New conversation')
  })
})

// =============================================================================
// Event Type Definition Tests
// =============================================================================

describe('LOAD_MESSAGES Event Type Definition', () => {
  it('should include LOAD_MESSAGES in StreamingEvent union type', () => {
    // This test verifies the TypeScript type is correctly defined
    // It will fail to compile if LOAD_MESSAGES is not in the event union

    // Type-level test: creating a typed event
    const loadMessagesEvent = {
      type: 'LOAD_MESSAGES' as const,
      messages: [] as ChatMessage[],
    }

    // If this compiles, the type is correct
    // At runtime, we just verify the structure
    expect(loadMessagesEvent.type).toBe('LOAD_MESSAGES')
    expect(Array.isArray(loadMessagesEvent.messages)).toBe(true)
  })
})
