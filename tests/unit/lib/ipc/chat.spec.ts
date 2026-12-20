/**
 * Chat IPC Multi-Session Tests
 *
 * Task 1.2: Add sessionId parameter to subscribeToChatEvents for multi-session routing.
 *
 * RED Phase TDD: These tests define the expected behavior for:
 * 1. Multi-session mode: subscribeToChatEvents(handlers, sessionId)
 * 2. Backward compatible mode: subscribeToChatEvents(handlers) (no sessionId)
 * 3. Event routing: multiple sessions receive independent events
 * 4. Cleanup: unlisten functions properly clean up session registrations
 *
 * Current implementation (chat.ts) does NOT support sessionId parameter.
 * These tests will FAIL until the implementation is updated.
 *
 * Event Types (43 total):
 * - 11 core: message/start, message/chunk, tool/starting, tool/start, tool/complete, tool/progress, usage/update, context/tokens, session/complete, session/cancelled, session/error
 * - 1 permission: permission/request
 * - 1 hook: hook/event
 * - 2 subagent: subagent/start, subagent/complete
 * - 2 task-progress: task/started, task/progress
 * - 1 rate-limited: session/rate-limited
 * - 1 question: question/request
 * - 1 widget: widget/render
 * - 1 project: project/context-change
 * - 1 title: session/title-generated
 * - 1 plugin-skills: plugin/skills-discovered
 * - 1 project-path-invalidated: project/path-invalidated
 * - 3 ccw: ccw/flow-update, ccw/queue-update, ccw/loop-update
 * - 3 para-pipeline: task/pipeline-update, task/para-progress, queue/update
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Total number of event listeners registered (must equal Object.keys(CHAT_EVENT_NAMES).length)
// 12 core (incl. tool/input-delta, IMPL-033) + 1 permission + 1 hook + 2 subagent + 3 task (started/progress/notification) + 1 rate-limited + 1 balance-warning + 1 question + 1 project + 1 title + 1 plugin-skills + 1 model-change + 1 agent-bind-result + 1 project-path-invalidated + 3 ccw + 8 orion-cli (F-003) + 1 delegation + 3 para-pipeline = 43
const TOTAL_EVENT_LISTENERS = 43

// =============================================================================
// Test Helpers
// =============================================================================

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

// =============================================================================
// Multi-Session Mode Tests
// =============================================================================

describe('subscribeToChatEvents', () => {
  // Mock Tauri event API
  const mockListen = vi.fn()
  const mockUnlisten = vi.fn()
  let eventHandlers: Map<string, (event: { payload: unknown }) => void>

  beforeEach(async () => {
    vi.resetModules()
    eventHandlers = new Map()

    // Mock @tauri-apps/api/event with handler capture
    vi.doMock('@tauri-apps/api/event', () => ({
      listen: vi.fn().mockImplementation(async (eventName: string, handler: (event: { payload: unknown }) => void) => {
        mockListen(eventName, handler)
        eventHandlers.set(eventName, handler)
        return mockUnlisten
      }),
    }))

    // Mock @tauri-apps/api/core
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: vi.fn().mockResolvedValue('mocked'),
    }))

    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    eventHandlers.clear()
  })

  // ===========================================================================
  // MS-1: Multi-Session Mode - Basic Registration
  // ===========================================================================

  describe('with sessionId (multi-session mode)', () => {
    it('registers handlers with chatEventBuffer for specific session', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()
      const sessionId = 'session_abc123'

      // Subscribe with sessionId
      await subscribeToChatEvents(handlers, sessionId)

      // Verify Tauri listeners are set up (24 event types total)
      expect(mockListen).toHaveBeenCalledTimes(TOTAL_EVENT_LISTENERS)

      // Simulate event arrival for this session's request
      const messageStartHandler = eventHandlers.get('orion://message/start')
      expect(messageStartHandler).toBeDefined()

      messageStartHandler?.({
        payload: {
          requestId: 'req_for_session_abc',
          messageId: 'msg_1',
          sessionId: sessionId, // Event includes sessionId for routing
        },
      })

      // Handler should receive the event
      expect(handlers.onMessageStart).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req_for_session_abc',
          messageId: 'msg_1',
        })
      )
    })

    it('returns unlisten function that unregisters session', async () => {
      const { subscribeToChatEvents, getSessionHandlers } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()
      const sessionId = 'session_to_unregister'

      // Subscribe with sessionId
      const unlisten = await subscribeToChatEvents(handlers, sessionId)

      // Verify session is registered
      // Note: This requires getSessionHandlers to be exported (GREEN phase will add it)
      const registeredSessions = getSessionHandlers?.()
      expect(registeredSessions?.has(sessionId)).toBe(true)

      // Call unlisten
      unlisten()

      // Session should be unregistered
      const sessionsAfterUnlisten = getSessionHandlers?.()
      expect(sessionsAfterUnlisten?.has(sessionId)).toBe(false)
    })

    it('routes events to correct session handler based on sessionId', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlersA = createMockHandlers()
      const handlersB = createMockHandlers()

      // Subscribe two different sessions
      await subscribeToChatEvents(handlersA, 'session_A')
      await subscribeToChatEvents(handlersB, 'session_B')

      // Simulate event for session_A
      const chunkHandler = eventHandlers.get('orion://message/chunk')
      chunkHandler?.({
        payload: {
          requestId: 'req_a',
          type: 'text',
          content: 'Hello from A',
          isPartial: true,
          sessionId: 'session_A', // Routes to session_A
        },
      })

      // Simulate event for session_B
      chunkHandler?.({
        payload: {
          requestId: 'req_b',
          type: 'text',
          content: 'Hello from B',
          isPartial: true,
          sessionId: 'session_B', // Routes to session_B
        },
      })

      // Each session's handler should only receive its own events
      expect(handlersA.onMessageChunk).toHaveBeenCalledTimes(1)
      expect(handlersA.onMessageChunk).toHaveBeenCalledWith(
        expect.objectContaining({ content: 'Hello from A' })
      )

      expect(handlersB.onMessageChunk).toHaveBeenCalledTimes(1)
      expect(handlersB.onMessageChunk).toHaveBeenCalledWith(
        expect.objectContaining({ content: 'Hello from B' })
      )
    })
  })

  // ===========================================================================
  // MS-2: Backward Compatibility Mode - No sessionId
  // ===========================================================================

  describe('without sessionId (backward compatible mode)', () => {
    it('works with existing API (no sessionId param)', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()

      // Subscribe without sessionId (backward compatible)
      await subscribeToChatEvents(handlers)

      // Should work exactly like before (24 listeners)
      expect(mockListen).toHaveBeenCalledTimes(TOTAL_EVENT_LISTENERS)

      // Events should still be delivered
      const messageStartHandler = eventHandlers.get('orion://message/start')
      messageStartHandler?.({
        payload: { requestId: 'req_legacy', messageId: 'msg_legacy' },
      })

      expect(handlers.onMessageStart).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'req_legacy' })
      )
    })

    it('updates handlers for default session', async () => {
      const { subscribeToChatEvents, getEventBuffer } = await import('@/lib/ipc/chat')

      const handlers1 = createMockHandlers()
      const handlers2 = createMockHandlers()

      // First subscription (no sessionId)
      await subscribeToChatEvents(handlers1)

      // Get buffer and spy on updateHandlers
      const buffer = getEventBuffer(handlers1)
      const updateHandlersSpy = vi.spyOn(buffer, 'updateHandlers')

      // Second subscription (no sessionId) - simulates React Strict Mode
      await subscribeToChatEvents(handlers2)

      // updateHandlers should be called for the default session
      expect(updateHandlersSpy).toHaveBeenCalledWith(handlers2)
    })

    it('returns unlisten function', async () => {
      const { subscribeToChatEvents, getSubscriptionRefCount } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()

      // Subscribe without sessionId
      const unlisten = await subscribeToChatEvents(handlers)

      expect(getSubscriptionRefCount()).toBe(1)

      // Unlisten should work
      unlisten()
      expect(getSubscriptionRefCount()).toBe(0)
    })
  })

  // ===========================================================================
  // MS-3: Event Routing
  // ===========================================================================

  describe('event routing', () => {
    it('multiple sessions receive independent events', async () => {
      const { subscribeToChatEvents, getEventBuffer } = await import('@/lib/ipc/chat')

      const sessionsData = [
        { sessionId: 'session_1', handlers: createMockHandlers() },
        { sessionId: 'session_2', handlers: createMockHandlers() },
        { sessionId: 'session_3', handlers: createMockHandlers() },
      ]

      // Subscribe all sessions
      for (const { sessionId, handlers } of sessionsData) {
        await subscribeToChatEvents(handlers, sessionId)
      }

      // Each session sends an event
      const toolStartHandler = eventHandlers.get('orion://tool/start')

      for (let i = 0; i < sessionsData.length; i++) {
        toolStartHandler?.({
          payload: {
            requestId: `req_${i}`,
            toolId: `tool_${i}`,
            name: `operation_${i}`,
            input: { index: i },
            sessionId: sessionsData[i].sessionId,
          },
        })
      }

      // Verify each session received exactly its own event
      for (let i = 0; i < sessionsData.length; i++) {
        const { handlers } = sessionsData[i]
        expect(handlers.onToolStart).toHaveBeenCalledTimes(1)
        expect(handlers.onToolStart).toHaveBeenCalledWith(
          expect.objectContaining({
            name: `operation_${i}`,
            input: { index: i },
          })
        )
      }
    })

    it('unlisten prevents further events for that session', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()
      const sessionId = 'session_unsubscribe_test'

      // Subscribe
      const unlisten = await subscribeToChatEvents(handlers, sessionId)

      // Receive first event
      const completeHandler = eventHandlers.get('orion://session/complete')
      completeHandler?.({
        payload: {
          requestId: 'req_1',
          sessionId,
          costUsd: 0.01,
          tokenCount: 100,
          durationMs: 500,
        },
      })

      expect(handlers.onSessionComplete).toHaveBeenCalledTimes(1)

      // Unsubscribe
      unlisten()

      // Second event should NOT be delivered
      completeHandler?.({
        payload: {
          requestId: 'req_2',
          sessionId,
          costUsd: 0.02,
          tokenCount: 200,
          durationMs: 600,
        },
      })

      // Still only 1 call (the first one)
      expect(handlers.onSessionComplete).toHaveBeenCalledTimes(1)
    })

    it('events without sessionId go to default handlers', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const defaultHandlers = createMockHandlers()
      const sessionHandlers = createMockHandlers()

      // Subscribe default (no sessionId) and a specific session
      await subscribeToChatEvents(defaultHandlers)
      await subscribeToChatEvents(sessionHandlers, 'session_specific')

      // Event WITHOUT sessionId should go to default
      const errorHandler = eventHandlers.get('orion://session/error')
      errorHandler?.({
        payload: {
          requestId: 'req_orphan',
          code: 'ERR_001',
          message: 'Something went wrong',
          recoverable: true,
          // No sessionId - should route to default
        },
      })

      // Default handler should receive it
      expect(defaultHandlers.onError).toHaveBeenCalledTimes(1)
      // Session-specific handler should NOT receive it
      expect(sessionHandlers.onError).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // MS-4: Edge Cases
  // ===========================================================================

  describe('edge cases', () => {
    it('handles duplicate sessionId subscription gracefully', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers1 = createMockHandlers()
      const handlers2 = createMockHandlers()
      const sessionId = 'session_duplicate'

      // Subscribe same sessionId twice with different handlers
      const unlisten1 = await subscribeToChatEvents(handlers1, sessionId)
      const unlisten2 = await subscribeToChatEvents(handlers2, sessionId)

      // Second subscription should update handlers (like React Strict Mode)
      const chunkHandler = eventHandlers.get('orion://message/chunk')
      chunkHandler?.({
        payload: {
          requestId: 'req_test',
          type: 'text',
          content: 'Test message',
          isPartial: false,
          sessionId,
        },
      })

      // Latest handlers should receive the event
      expect(handlers2.onMessageChunk).toHaveBeenCalledTimes(1)

      // Cleanup both
      unlisten1()
      unlisten2()
    })

    it('handles events for unknown sessionId gracefully', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()

      // Subscribe a specific session
      await subscribeToChatEvents(handlers, 'session_known')

      // Event for unknown session should be dropped (not cause error)
      const messageHandler = eventHandlers.get('orion://message/chunk')

      // This should not throw
      expect(() => {
        messageHandler?.({
          payload: {
            requestId: 'req_unknown',
            type: 'text',
            content: 'Lost message',
            isPartial: false,
            sessionId: 'session_unknown', // Not subscribed
          },
        })
      }).not.toThrow()

      // Known session handler should not receive it
      expect(handlers.onMessageChunk).not.toHaveBeenCalled()
    })

    it('preserves session isolation during rapid subscribe/unsubscribe', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const allHandlers: ReturnType<typeof createMockHandlers>[] = []
      const allUnlisteners: (() => void)[] = []

      // Rapid subscribe/unsubscribe cycles
      for (let i = 0; i < 5; i++) {
        const handlers = createMockHandlers()
        allHandlers.push(handlers)

        const unlisten = await subscribeToChatEvents(handlers, `session_rapid_${i}`)
        allUnlisteners.push(unlisten)

        // Unsubscribe every other one immediately
        if (i % 2 === 0) {
          unlisten()
        }
      }

      // Send event to session_rapid_1 (should be active)
      const chunkHandler = eventHandlers.get('orion://message/chunk')
      chunkHandler?.({
        payload: {
          requestId: 'req_rapid',
          type: 'text',
          content: 'Rapid test',
          isPartial: false,
          sessionId: 'session_rapid_1',
        },
      })

      // Only session_1 handler should receive it
      expect(allHandlers[1].onMessageChunk).toHaveBeenCalledTimes(1)

      // session_0, 2, 4 were unsubscribed
      expect(allHandlers[0].onMessageChunk).not.toHaveBeenCalled()
      expect(allHandlers[2].onMessageChunk).not.toHaveBeenCalled()
      expect(allHandlers[4].onMessageChunk).not.toHaveBeenCalled()
    })

    it('falls back to default buffer for SDK sessionId in backward-compatible mode', async () => {
      /**
       * BUG FIX TEST: Phase 1 concurrent sessions
       *
       * When subscribed WITHOUT sessionId (backward-compatible mode), events
       * with SDK sessionIds (from Claude) should route to the default buffer,
       * NOT be dropped. This fixes the stuck UI bug where session complete
       * events were dropped.
       */
      const { subscribeToChatEvents, getEventBuffer } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()

      // Subscribe WITHOUT sessionId (backward-compatible mode)
      const unlisten = await subscribeToChatEvents(handlers)

      // Get the buffer and set ready
      const buffer = getEventBuffer(handlers)
      buffer.setReady()

      // Simulate SDK session complete event WITH sessionId from Claude
      const completeHandler = eventHandlers.get('orion://session/complete')
      completeHandler?.({
        payload: {
          requestId: 'req_test',
          sessionId: 'sdk-session-id-from-claude', // SDK session ID
          costUsd: 0.001,
          tokenCount: 100,
          durationMs: 500,
        },
      })

      // Handler SHOULD receive the event (not be dropped)
      expect(handlers.onSessionComplete).toHaveBeenCalledTimes(1)
      expect(handlers.onSessionComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req_test',
          sessionId: 'sdk-session-id-from-claude',
        })
      )

      unlisten()
    })
  })

  // ===========================================================================
  // MS-5: Type Safety
  // ===========================================================================

  describe('type safety', () => {
    it('sessionId parameter is optional string', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = createMockHandlers()

      // All of these should be valid calls:
      await subscribeToChatEvents(handlers) // No sessionId
      await subscribeToChatEvents(handlers, undefined) // Explicit undefined
      await subscribeToChatEvents(handlers, 'session_string') // String sessionId

      // TypeScript would catch invalid types at compile time
      expect(true).toBe(true)
    })
  })
})
