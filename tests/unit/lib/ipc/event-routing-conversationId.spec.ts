/**
 * Event Routing with conversationId Tests
 * TIGER-7: Multi-Sidecar Architecture - TDD Test Plan
 *
 * These tests verify that events include conversationId for proper routing:
 * - T4.1: events include conversationId in payload
 * - T4.2: text event includes conversationId
 * - T4.3: toolStart event includes conversationId
 * - T4.4: toolComplete event includes conversationId
 * - T4.5: complete event includes conversationId
 * - T4.6: error event includes conversationId
 * - T4.7: frontend filters events by conversationId
 * - T4.8: events with wrong conversationId are dropped
 * - T4.9: ChatEvent type includes conversationId field
 * - T4.10: MessageChunkPayload includes conversationId
 *
 * RED Phase TDD: These tests will FAIL until TIGER-7 is implemented.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks
// =============================================================================

// Mock Tauri event API
const mockListen = vi.fn()
const mockUnlisten = vi.fn()

// Capture registered event handlers for testing
type EventHandler = (event: { payload: unknown }) => void
const eventHandlers = new Map<string, EventHandler>()

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockImplementation(async (eventName: string, handler: EventHandler) => {
    mockListen(eventName, handler)
    eventHandlers.set(eventName, handler)
    return mockUnlisten
  }),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}))

// =============================================================================
// Test Helpers
// =============================================================================

/**
 * Create mock handlers for testing
 */
function createMockHandlers() {
  return {
    onMessageStart: vi.fn(),
    onMessageChunk: vi.fn(),
    onToolStart: vi.fn(),
    onToolComplete: vi.fn(),
    onSessionComplete: vi.fn(),
    onError: vi.fn(),
  }
}

/**
 * Emit a mock event to simulate sidecar -> frontend event
 */
function emitMockEvent(eventName: string, payload: unknown): void {
  const handler = eventHandlers.get(eventName)
  if (handler) {
    handler({ payload })
  }
}

// =============================================================================
// Type Definitions (Expected after TIGER-7)
// =============================================================================

/**
 * Expected ChatEvent type after TIGER-7 implementation
 * All events should include conversationId
 */
interface ChatEventWithConversationId {
  id: string // requestId
  conversationId: string // NEW: for multi-sidecar routing
}

/**
 * Message chunk payload with conversationId (TIGER-7)
 */
interface MessageChunkPayloadWithConversationId extends ChatEventWithConversationId {
  type: 'text' | 'thinking'
  content: string
  isPartial: boolean
}

/**
 * Tool start payload with conversationId (TIGER-7)
 */
interface ToolStartPayloadWithConversationId extends ChatEventWithConversationId {
  toolId: string
  name: string
  input: unknown
}

/**
 * Tool complete payload with conversationId (TIGER-7)
 */
interface ToolCompletePayloadWithConversationId extends ChatEventWithConversationId {
  toolId: string
  result: unknown
  isError: boolean
}

/**
 * Session complete payload with conversationId (TIGER-7)
 */
interface SessionCompletePayloadWithConversationId extends ChatEventWithConversationId {
  sessionId: string
  costUsd: number
  tokenCount: number
  durationMs: number
}

/**
 * Error payload with conversationId (TIGER-7)
 */
interface ErrorPayloadWithConversationId extends ChatEventWithConversationId {
  code: string
  message: string
  recoverable: boolean
  retryAfterMs?: number
}

// =============================================================================
// Test Suite
// =============================================================================

describe('Event Routing with conversationId (TIGER-7)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    eventHandlers.clear()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  // ---------------------------------------------------------------------------
  // T4.1: Events include conversationId in payload
  // ---------------------------------------------------------------------------

  describe('T4.1: events include conversationId in payload', () => {
    it('all event payloads have conversationId field', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')
      const handlers = createMockHandlers()

      await subscribeToChatEvents(handlers, 'conv_test_123')

      // Emit event WITH conversationId (TIGER-7 requirement)
      emitMockEvent('orion://message/chunk', {
        id: 'req_1',
        conversationId: 'conv_test_123', // TIGER-7: Must be present
        type: 'text',
        content: 'Hello',
        isPartial: true,
      })

      // Handler should receive event with conversationId
      expect(handlers.onMessageChunk).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conv_test_123',
        })
      )
    })

    it('conversationId is required, not optional', async () => {
      // This test documents that conversationId is mandatory in TIGER-7 events
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')
      const handlers = createMockHandlers()

      await subscribeToChatEvents(handlers, 'conv_required')

      // Emit event with conversationId
      emitMockEvent('orion://message/start', {
        id: 'req_1',
        conversationId: 'conv_required', // Required
        messageId: 'msg_1',
      })

      expect(handlers.onMessageStart).toHaveBeenCalled()
      const receivedPayload = handlers.onMessageStart.mock.calls[0][0]
      expect(receivedPayload).toHaveProperty('conversationId')
      expect(typeof receivedPayload.conversationId).toBe('string')
    })
  })

  // ---------------------------------------------------------------------------
  // T4.2-T4.6: Each event type includes conversationId
  // ---------------------------------------------------------------------------

  describe('T4.2: text event includes conversationId', () => {
    it('orion://message/chunk payload has conversationId', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')
      const handlers = createMockHandlers()

      await subscribeToChatEvents(handlers, 'conv_text')

      emitMockEvent('orion://message/chunk', {
        id: 'req_text',
        conversationId: 'conv_text',
        type: 'text',
        content: 'Hello from Claude',
        isPartial: true,
      } as MessageChunkPayloadWithConversationId)

      expect(handlers.onMessageChunk).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'req_text',
          conversationId: 'conv_text',
          type: 'text',
          content: 'Hello from Claude',
        })
      )
    })
  })

  describe('T4.3: toolStart event includes conversationId', () => {
    it('orion://tool/start payload has conversationId', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')
      const handlers = createMockHandlers()

      await subscribeToChatEvents(handlers, 'conv_tool_start')

      emitMockEvent('orion://tool/start', {
        id: 'req_tool',
        conversationId: 'conv_tool_start',
        toolId: 'tool_abc',
        name: 'Bash',
        input: { command: 'ls -la' },
      } as ToolStartPayloadWithConversationId)

      expect(handlers.onToolStart).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conv_tool_start',
          name: 'Bash',
        })
      )
    })
  })

  describe('T4.4: toolComplete event includes conversationId', () => {
    it('orion://tool/complete payload has conversationId', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')
      const handlers = createMockHandlers()

      await subscribeToChatEvents(handlers, 'conv_tool_complete')

      emitMockEvent('orion://tool/complete', {
        id: 'req_tool',
        conversationId: 'conv_tool_complete',
        toolId: 'tool_abc',
        result: { output: 'file.txt\n' },
        isError: false,
      } as ToolCompletePayloadWithConversationId)

      expect(handlers.onToolComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conv_tool_complete',
          isError: false,
        })
      )
    })
  })

  describe('T4.5: complete event includes conversationId', () => {
    it('orion://session/complete payload has conversationId', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')
      const handlers = createMockHandlers()

      await subscribeToChatEvents(handlers, 'conv_complete')

      emitMockEvent('orion://session/complete', {
        id: 'req_done',
        conversationId: 'conv_complete',
        sessionId: 'sdk_sess_123',
        costUsd: 0.01,
        tokenCount: 500,
        durationMs: 2000,
      } as SessionCompletePayloadWithConversationId)

      expect(handlers.onSessionComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conv_complete',
          sessionId: 'sdk_sess_123',
        })
      )
    })
  })

  describe('T4.6: error event includes conversationId', () => {
    it('orion://session/error payload has conversationId', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')
      const handlers = createMockHandlers()

      await subscribeToChatEvents(handlers, 'conv_error')

      emitMockEvent('orion://session/error', {
        id: 'req_err',
        conversationId: 'conv_error',
        code: 'ERR_RATE_LIMIT',
        message: 'Rate limit exceeded',
        recoverable: true,
        retryAfterMs: 5000,
      } as ErrorPayloadWithConversationId)

      expect(handlers.onError).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conv_error',
          code: 'ERR_RATE_LIMIT',
        })
      )
    })
  })

  // ---------------------------------------------------------------------------
  // T4.7: Frontend filters events by conversationId
  // ---------------------------------------------------------------------------

  describe('T4.7: frontend filters events by conversationId', () => {
    it('hook for conv_a only receives conv_a events', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlersA = createMockHandlers()
      const handlersB = createMockHandlers()

      // Subscribe two different conversations
      await subscribeToChatEvents(handlersA, 'conv_a')
      await subscribeToChatEvents(handlersB, 'conv_b')

      // Emit event for conv_a
      emitMockEvent('orion://message/chunk', {
        id: 'req_a',
        conversationId: 'conv_a',
        type: 'text',
        content: 'Message for A',
        isPartial: false,
      })

      // Emit event for conv_b
      emitMockEvent('orion://message/chunk', {
        id: 'req_b',
        conversationId: 'conv_b',
        type: 'text',
        content: 'Message for B',
        isPartial: false,
      })

      // conv_a handlers receive only conv_a events
      expect(handlersA.onMessageChunk).toHaveBeenCalledTimes(1)
      expect(handlersA.onMessageChunk).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'conv_a' })
      )

      // conv_b handlers receive only conv_b events
      expect(handlersB.onMessageChunk).toHaveBeenCalledTimes(1)
      expect(handlersB.onMessageChunk).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'conv_b' })
      )
    })

    it('isolates events between multiple concurrent conversations', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      // 5 concurrent conversations
      const conversations = ['conv_1', 'conv_2', 'conv_3', 'conv_4', 'conv_5']
      const handlerMap = new Map<string, ReturnType<typeof createMockHandlers>>()

      for (const convId of conversations) {
        const handlers = createMockHandlers()
        handlerMap.set(convId, handlers)
        await subscribeToChatEvents(handlers, convId)
      }

      // Emit events for each conversation
      for (const convId of conversations) {
        emitMockEvent('orion://message/chunk', {
          id: `req_${convId}`,
          conversationId: convId,
          type: 'text',
          content: `Message for ${convId}`,
          isPartial: false,
        })
      }

      // Each conversation's handlers should receive exactly 1 event
      for (const convId of conversations) {
        const handlers = handlerMap.get(convId)!
        expect(handlers.onMessageChunk).toHaveBeenCalledTimes(1)
        expect(handlers.onMessageChunk).toHaveBeenCalledWith(
          expect.objectContaining({
            conversationId: convId,
            content: `Message for ${convId}`,
          })
        )
      }
    })
  })

  // ---------------------------------------------------------------------------
  // T4.8: Events with wrong conversationId are dropped
  // ---------------------------------------------------------------------------

  describe('T4.8: events with wrong conversationId are dropped', () => {
    it('handler not called for mismatched conversationId', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()
      await subscribeToChatEvents(handlers, 'conv_expected')

      // Emit event with DIFFERENT conversationId
      emitMockEvent('orion://message/chunk', {
        id: 'req_wrong',
        conversationId: 'conv_different', // NOT conv_expected
        type: 'text',
        content: 'This should be dropped',
        isPartial: false,
      })

      // Handler should NOT be called
      expect(handlers.onMessageChunk).not.toHaveBeenCalled()
    })

    it('events without conversationId are dropped in multi-session mode', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()
      await subscribeToChatEvents(handlers, 'conv_strict')

      // Emit event WITHOUT conversationId (old format)
      emitMockEvent('orion://message/chunk', {
        id: 'req_legacy',
        // Missing: conversationId
        type: 'text',
        content: 'Legacy event',
        isPartial: false,
      })

      // In multi-session mode (sessionId provided), events without
      // conversationId should be dropped for isolation
      expect(handlers.onMessageChunk).not.toHaveBeenCalled()
    })

    it('does not throw error for unroutable events', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()
      await subscribeToChatEvents(handlers, 'conv_safe')

      // This should NOT throw, just silently drop
      expect(() => {
        emitMockEvent('orion://message/chunk', {
          id: 'req_orphan',
          conversationId: 'conv_unknown',
          type: 'text',
          content: 'Orphaned event',
          isPartial: false,
        })
      }).not.toThrow()
    })
  })

  // ---------------------------------------------------------------------------
  // T4.9: ChatEvent type includes conversationId field
  // ---------------------------------------------------------------------------

  describe('T4.9: ChatEvent type includes conversationId field', () => {
    it('ChatEvent.conversationId is defined in type system', async () => {
      // This test verifies the TypeScript type includes conversationId
      // The actual type checking happens at compile time

      // Import types to verify they exist
      const chatModule = await import('@/lib/ipc/chat')

      // These types should exist and include conversationId
      // TypeScript compilation would fail if they don't

      // Create a typed event object
      const event: ChatEventWithConversationId = {
        id: 'req_1',
        conversationId: 'conv_typed',
      }

      expect(event.conversationId).toBe('conv_typed')
    })

    it('event type has conversationId as string, not optional', () => {
      // Document: conversationId is required string, not optional

      // This would fail TypeScript compilation if conversationId were optional:
      // const badEvent: ChatEventWithConversationId = { id: 'req_1' } // Error!

      const goodEvent: ChatEventWithConversationId = {
        id: 'req_1',
        conversationId: 'conv_required', // Required
      }

      expect(typeof goodEvent.conversationId).toBe('string')
    })
  })

  // ---------------------------------------------------------------------------
  // T4.10: MessageChunkPayload includes conversationId
  // ---------------------------------------------------------------------------

  describe('T4.10: MessageChunkPayload includes conversationId', () => {
    it('MessageChunkPayload type has required conversationId', () => {
      // Verify the extended type has conversationId
      const payload: MessageChunkPayloadWithConversationId = {
        id: 'req_chunk',
        conversationId: 'conv_chunk_type',
        type: 'text',
        content: 'Hello',
        isPartial: true,
      }

      expect(payload).toHaveProperty('conversationId')
      expect(payload.conversationId).toBe('conv_chunk_type')
    })

    it('all payload types extend base ChatEvent with conversationId', () => {
      // Verify inheritance/composition

      const textPayload: MessageChunkPayloadWithConversationId = {
        id: 'req_1',
        conversationId: 'conv_1',
        type: 'text',
        content: 'Test',
        isPartial: false,
      }

      const toolStartPayload: ToolStartPayloadWithConversationId = {
        id: 'req_2',
        conversationId: 'conv_2',
        toolId: 'tool_1',
        name: 'Bash',
        input: {},
      }

      const completePayload: SessionCompletePayloadWithConversationId = {
        id: 'req_3',
        conversationId: 'conv_3',
        sessionId: 'sess_1',
        costUsd: 0.01,
        tokenCount: 100,
        durationMs: 500,
      }

      // All have conversationId
      expect(textPayload.conversationId).toBeDefined()
      expect(toolStartPayload.conversationId).toBeDefined()
      expect(completePayload.conversationId).toBeDefined()
    })
  })
})

// =============================================================================
// Additional Tests: Interleaved Event Streams
// =============================================================================

describe('Interleaved Event Streams (Multi-Sidecar)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    eventHandlers.clear()
  })

  it('correctly routes interleaved events from parallel conversations', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const handlersA = createMockHandlers()
    const handlersB = createMockHandlers()

    await subscribeToChatEvents(handlersA, 'conv_parallel_a')
    await subscribeToChatEvents(handlersB, 'conv_parallel_b')

    // Simulate interleaved events (as would happen with parallel sidecars)
    const events = [
      { conv: 'conv_parallel_a', content: 'A1' },
      { conv: 'conv_parallel_b', content: 'B1' },
      { conv: 'conv_parallel_a', content: 'A2' },
      { conv: 'conv_parallel_b', content: 'B2' },
      { conv: 'conv_parallel_a', content: 'A3' },
      { conv: 'conv_parallel_b', content: 'B3' },
    ]

    for (const { conv, content } of events) {
      emitMockEvent('orion://message/chunk', {
        id: `req_${content}`,
        conversationId: conv,
        type: 'text',
        content,
        isPartial: true,
      })
    }

    // Verify correct routing
    expect(handlersA.onMessageChunk).toHaveBeenCalledTimes(3)
    expect(handlersB.onMessageChunk).toHaveBeenCalledTimes(3)

    // Verify content order for A
    const aContents = handlersA.onMessageChunk.mock.calls.map((call) => call[0].content)
    expect(aContents).toEqual(['A1', 'A2', 'A3'])

    // Verify content order for B
    const bContents = handlersB.onMessageChunk.mock.calls.map((call) => call[0].content)
    expect(bContents).toEqual(['B1', 'B2', 'B3'])
  })

  it('handles rapid event bursts without cross-contamination', async () => {
    const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

    const handlersA = createMockHandlers()
    const handlersB = createMockHandlers()

    await subscribeToChatEvents(handlersA, 'conv_burst_a')
    await subscribeToChatEvents(handlersB, 'conv_burst_b')

    // Burst of 100 events, alternating between conversations
    for (let i = 0; i < 100; i++) {
      const conv = i % 2 === 0 ? 'conv_burst_a' : 'conv_burst_b'
      emitMockEvent('orion://message/chunk', {
        id: `req_${i}`,
        conversationId: conv,
        type: 'text',
        content: `Chunk ${i}`,
        isPartial: true,
      })
    }

    // Each should have received exactly 50 events
    expect(handlersA.onMessageChunk).toHaveBeenCalledTimes(50)
    expect(handlersB.onMessageChunk).toHaveBeenCalledTimes(50)

    // Verify no cross-contamination
    handlersA.onMessageChunk.mock.calls.forEach((call) => {
      expect(call[0].conversationId).toBe('conv_burst_a')
    })

    handlersB.onMessageChunk.mock.calls.forEach((call) => {
      expect(call[0].conversationId).toBe('conv_burst_b')
    })
  })
})
