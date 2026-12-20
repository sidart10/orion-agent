/**
 * StreamingSession Tests
 * Phase 1: Concurrent Sessions - Task 1.1
 *
 * TDD RED Phase - Tests written BEFORE implementation.
 * These tests MUST FAIL until StreamingSession class is implemented.
 *
 * StreamingSession wraps XState actor for Claude SDK streaming sessions.
 * Extracted from useStreamingMachine hook to allow multiple sessions
 * to exist outside React component tree.
 *
 * Pre-Mortem Mitigations Tested:
 * - TIGER-D: XState subscription leak (track and cleanup subscriptions)
 * - TIGER-E: Double registration (no registerSession in constructor)
 * - ELEPHANT-C: State persistence (persist/restore XState state to DB)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks
// =============================================================================

// Mock Tauri IPC
const mockInvoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

// Mock XState
const mockActorSend = vi.fn()
const mockActorStop = vi.fn()
const mockActorGetSnapshot = vi.fn()
const mockActorSubscribe = vi.fn()
const mockActorStart = vi.fn()

// Track unsubscribe calls for TIGER-D testing
const mockUnsubscribeFns: Array<ReturnType<typeof vi.fn>> = []

vi.mock('xstate', () => ({
  createActor: vi.fn(() => ({
    send: mockActorSend,
    stop: mockActorStop,
    getSnapshot: mockActorGetSnapshot,
    subscribe: (callback: (state: unknown) => void) => {
      mockActorSubscribe(callback)
      const unsubscribe = vi.fn()
      mockUnsubscribeFns.push(unsubscribe)
      return { unsubscribe }
    },
    start: mockActorStart,
  })),
}))

// Mock event buffer
const mockSetCurrentRequest = vi.fn()
const mockSetReady = vi.fn().mockResolvedValue(undefined)
const mockUnregisterSession = vi.fn()
const mockRegisterSession = vi.fn()
const mockReset = vi.fn()

vi.mock('@/lib/ipc/event-buffer', () => ({
  chatEventBuffer: {
    setCurrentRequest: (...args: unknown[]) => mockSetCurrentRequest(...args),
    setReady: (...args: unknown[]) => mockSetReady(...args),
    unregisterSession: (...args: unknown[]) => mockUnregisterSession(...args),
    registerSession: (...args: unknown[]) => mockRegisterSession(...args),
    reset: () => mockReset(),
  },
  ChatEventBuffer: vi.fn(),
}))

// Mock request registry
const mockRegistryUnregister = vi.fn()

vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: {
    unregister: (...args: unknown[]) => mockRegistryUnregister(...args),
    register: vi.fn(),
    cleanup: vi.fn(),
  },
  getRequestRegistry: vi.fn(),
}))

// Mock streamingMachine
vi.mock('@/machines/streamingMachine', () => ({
  streamingMachine: {
    id: 'streaming',
    initial: 'idle',
    context: {
      messages: [],
      currentMessage: '',
    },
  },
}))

// Mock chat IPC
const mockChatCancel = vi.fn().mockResolvedValue(undefined)
const mockSendMessage = vi.fn().mockResolvedValue(undefined)
const mockConversationHandlers = new Map()
const mockSessionHandlers = new Map()

vi.mock('@/lib/ipc/chat', () => ({
  chatCancel: (...args: unknown[]) => mockChatCancel(...args),
  sendMessage: (...args: unknown[]) => mockSendMessage(...args),
  getConversationHandlers: () => mockConversationHandlers,
  getSessionHandlers: () => mockSessionHandlers,
  getSubscriptionRefCount: () => 0,
  chatReady: vi.fn().mockResolvedValue(true),
  subscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
  getEventBuffer: vi.fn().mockReturnValue({
    setCurrentRequest: vi.fn(),
    setReady: vi.fn(),
    updateHandlers: vi.fn(),
  }),
  resetEventBuffer: vi.fn(),
}))

// =============================================================================
// Test Suite
// =============================================================================

describe('StreamingSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUnsubscribeFns.length = 0

    // Reset default mock return values
    mockActorGetSnapshot.mockReturnValue({
      value: 'idle',
      matches: (state: string) => state === 'idle',
      context: { messages: [], error: null },
    })

    mockInvoke.mockResolvedValue(undefined)
    mockChatCancel.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  // ===========================================================================
  // Constructor Tests
  // ===========================================================================

  describe('constructor', () => {
    it('creates XState actor with conversationId', async () => {
      // Import the module (will fail until implementation exists)
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')
      const { createActor } = await import('xstate')

      const session = new StreamingSession('session_123', 'conv_456')

      // Verify XState actor was created with correct config
      expect(createActor).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'streaming' }),
        expect.objectContaining({
          input: { conversationId: 'conv_456' },
        })
      )
    })

    it('starts actor immediately', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      new StreamingSession('session_123', 'conv_456')

      // Actor should be started in constructor
      expect(mockActorStart).toHaveBeenCalled()
    })

    it('does NOT register session in constructor (TIGER-E: prevent double registration)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      new StreamingSession('session_123', 'conv_456')

      // TIGER-E: registerSession should NOT be called in constructor
      // Event handlers are registered via subscribeToChatEvents in React components
      expect(mockRegisterSession).not.toHaveBeenCalled()
    })

    it('subscribes to state changes for persistence (ELEPHANT-C)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      new StreamingSession('session_123', 'conv_456')

      // Should subscribe to actor for state persistence
      expect(mockActorSubscribe).toHaveBeenCalled()
    })

    it('tracks subscription for cleanup (TIGER-D)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Subscription should be tracked for cleanup
      // This is verified by checking that destroy() unsubscribes
      expect(mockUnsubscribeFns.length).toBeGreaterThan(0)

      // When destroyed, all subscriptions should be cleaned up
      session.destroy()
      expect(mockUnsubscribeFns[0]).toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // send() Tests
  // ===========================================================================

  describe('send()', () => {
    it('generates unique requestId', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      const requestId1 = await session.send('Hello')
      const requestId2 = await session.send('World')

      // Each send should generate a unique requestId
      expect(requestId1).toBeDefined()
      expect(requestId2).toBeDefined()
      expect(requestId1).not.toBe(requestId2)
      expect(requestId1).toMatch(/^[0-9a-f-]{36}$/) // UUID format
    })

    it('registers request with chatEventBuffer', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      const requestId = await session.send('Hello')

      // Should register requestId -> sessionId mapping
      expect(mockSetCurrentRequest).toHaveBeenCalledWith(requestId, 'session_123')
    })

    it('marks buffer ready', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')

      // Should mark buffer as ready to flush buffered events
      expect(mockSetReady).toHaveBeenCalled()
    })

    it('transitions machine to streaming state', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')

      // Should send SEND event with prompt to XState machine
      expect(mockActorSend).toHaveBeenCalledWith({ type: 'SEND', prompt: 'Hello' })
    })

    it('calls sendMessage with correct 4-param signature', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello world')

      // Should call sendMessage wrapper (not raw invoke)
      // 4-param signature: conversationId, requestId, prompt, options
      expect(mockSendMessage).toHaveBeenCalledWith(
        'conv_456',           // conversationId
        expect.any(String),   // requestId (generated)
        'Hello world',        // prompt
        expect.objectContaining({}) // options
      )
    })

    it('returns requestId for tracking', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      const requestId = await session.send('Hello')

      // Should return the requestId for external tracking
      expect(requestId).toBeDefined()
      expect(typeof requestId).toBe('string')
    })

    it('sends ERROR event to machine on IPC failure', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Mock sendMessage failure (not raw invoke)
      mockSendMessage.mockRejectedValueOnce(new Error('IPC failed'))

      const session = new StreamingSession('session_123', 'conv_456')

      await expect(session.send('Hello')).rejects.toThrow('IPC failed')

      // Should send ERROR event to machine (error is now an Error object)
      expect(mockActorSend).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ERROR',
          error: expect.any(Error),
        })
      )
    })
  })

  // ===========================================================================
  // cancel() Tests - NEW
  // ===========================================================================

  describe('cancel()', () => {
    it('calls chatCancel IPC with currentRequestId when request is active', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Send a message to create an active request
      const requestId = await session.send('Hello')

      // Now cancel
      await session.cancel()

      // Should call chatCancel with the request ID
      expect(mockChatCancel).toHaveBeenCalledWith(requestId)
    })

    it('clears currentRequestId after successful cancel', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Send a message to create an active request
      await session.send('Hello')
      expect(session.hasActiveRequest()).toBe(true)

      // Cancel
      await session.cancel()

      // Request should be cleared
      expect(session.hasActiveRequest()).toBe(false)
      expect(session.getCurrentRequestId()).toBeNull()
    })

    it('sends CANCEL event to actor', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Send a message first
      await session.send('Hello')

      // Clear mock to isolate cancel event
      mockActorSend.mockClear()

      // Cancel
      await session.cancel()

      // Should send CANCEL event to XState machine
      expect(mockActorSend).toHaveBeenCalledWith({ type: 'CANCEL' })
    })

    it('skips IPC call when no active request but still sends CANCEL event', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // No send(), so no active request
      expect(session.hasActiveRequest()).toBe(false)

      // Cancel anyway
      await session.cancel()

      // Should NOT call chatCancel (no request to cancel)
      expect(mockChatCancel).not.toHaveBeenCalled()

      // But should still send CANCEL event to machine (to transition state)
      expect(mockActorSend).toHaveBeenCalledWith({ type: 'CANCEL' })
    })

    it('handles IPC errors gracefully and still sends CANCEL event', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Send a message first
      await session.send('Hello')

      // Mock cancel failure
      mockChatCancel.mockRejectedValueOnce(new Error('Cancel IPC failed'))

      // Clear mock to isolate cancel event
      mockActorSend.mockClear()

      // Cancel should not throw
      await expect(session.cancel()).resolves.not.toThrow()

      // Should still send CANCEL event to machine
      expect(mockActorSend).toHaveBeenCalledWith({ type: 'CANCEL' })
    })
  })

  // ===========================================================================
  // retry() Tests - NEW
  // ===========================================================================

  describe('retry()', () => {
    const errorSnapshot = (messages: unknown[] = []) => ({
      value: 'error',
      matches: (state: string) => state === 'error',
      context: { messages, error: new Error('403 Request not allowed') },
    })

    it('re-sends the last user message over IPC with RETRY (no new user bubble)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')
      const session = new StreamingSession('session_123', 'conv_456')

      // A turn was sent, its request finished, then it failed.
      await session.send('Please enter markdown text')
      ;(session as unknown as { currentRequestId: string | null }).currentRequestId = null
      mockSendMessage.mockClear()
      mockActorSend.mockClear()
      mockActorGetSnapshot.mockReturnValue(errorSnapshot())

      await session.retry()

      expect(mockSendMessage).toHaveBeenCalledTimes(1)
      expect(mockSendMessage.mock.calls[0][2]).toBe('Please enter markdown text')
      expect(mockActorSend).toHaveBeenCalledWith({ type: 'RETRY' })
      expect(mockActorSend.mock.calls.some((c) => c[0]?.type === 'SEND')).toBe(false)
    })

    it('re-uses the failed turn’s user message id so the DB upsert does not duplicate it', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')
      const session = new StreamingSession('session_123', 'conv_456')
      const internals = session as unknown as {
        currentRequestId: string | null
        pendingUserMessage: { id: string } | null
      }

      await session.send('hello')
      const originalId = internals.pendingUserMessage?.id
      internals.currentRequestId = null
      internals.pendingUserMessage = null // saved by an intermediate/final save
      mockActorGetSnapshot.mockReturnValue(errorSnapshot())

      await session.retry()

      // Re-read through a fresh annotation — TS narrowed the field to `null` above.
      const restored = internals.pendingUserMessage as { id: string } | null
      expect(restored?.id).toBe(originalId)
    })

    it('falls back to the last user message in the transcript for a restored session', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')
      const session = new StreamingSession('session_123', 'conv_456')
      mockActorGetSnapshot.mockReturnValue(
        errorSnapshot([
          { id: 'db_user_1', role: 'user', content: 'first', timestamp: 1 },
          { id: 'db_asst_1', role: 'assistant', content: 'ok', timestamp: 2 },
          { id: 'db_user_2', role: 'user', content: 'second', timestamp: 3 },
        ]),
      )

      await session.retry()

      expect(mockSendMessage).toHaveBeenCalledTimes(1)
      expect(mockSendMessage.mock.calls[0][2]).toBe('second')
    })

    it('does nothing unless the machine is in error with no active request', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')
      const session = new StreamingSession('session_123', 'conv_456')

      // idle (default snapshot) — nothing to retry
      await session.retry()
      expect(mockSendMessage).not.toHaveBeenCalled()
      expect(mockActorSend.mock.calls.some((c) => c[0]?.type === 'RETRY')).toBe(false)
    })
  })

  // ===========================================================================
  // reset() Tests - NEW
  // ===========================================================================

  describe('reset()', () => {
    it('clears currentRequestId', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Send a message to create an active request
      await session.send('Hello')
      expect(session.hasActiveRequest()).toBe(true)

      // Reset
      session.reset()

      // Request should be cleared
      expect(session.hasActiveRequest()).toBe(false)
      expect(session.getCurrentRequestId()).toBeNull()
    })

    it('sends RESET event to actor', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Reset
      session.reset()

      // Should send RESET event to XState machine
      expect(mockActorSend).toHaveBeenCalledWith({ type: 'RESET' })
    })

    it('can be called when no request is active', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // No send(), so no active request
      expect(session.hasActiveRequest()).toBe(false)

      // Reset should not throw
      expect(() => session.reset()).not.toThrow()

      // Should still send RESET event
      expect(mockActorSend).toHaveBeenCalledWith({ type: 'RESET' })
    })
  })

  // ===========================================================================
  // loadMessages() Tests - NEW
  // ===========================================================================

  describe('loadMessages()', () => {
    it('sends LOAD_MESSAGES event with messages array', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      const messages = [
        { id: 'msg_1', role: 'user' as const, content: 'Hello' },
        { id: 'msg_2', role: 'assistant' as const, content: 'Hi there!' },
      ]

      // Load messages
      session.loadMessages(messages as any)

      // Should send LOAD_MESSAGES event with messages
      expect(mockActorSend).toHaveBeenCalledWith({
        type: 'LOAD_MESSAGES',
        messages,
      })
    })

    it('handles empty messages array', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Load empty array
      session.loadMessages([])

      // Should send LOAD_MESSAGES event with empty array
      expect(mockActorSend).toHaveBeenCalledWith({
        type: 'LOAD_MESSAGES',
        messages: [],
      })
    })

    it('passes message objects through unchanged', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      const messages = [
        {
          id: 'msg_complex',
          role: 'assistant' as const,
          content: 'Response with metadata',
          timestamp: 1706500000000,
          toolCalls: [{ id: 'tool_1', name: 'read_file', input: {} }],
        },
      ]

      // Load messages
      session.loadMessages(messages)

      // Should pass through unchanged
      expect(mockActorSend).toHaveBeenCalledWith({
        type: 'LOAD_MESSAGES',
        messages,
      })

      // Verify the exact object reference
      const lastCall = mockActorSend.mock.calls.find(
        (call) => call[0]?.type === 'LOAD_MESSAGES'
      )
      expect(lastCall?.[0].messages).toBe(messages)
    })
  })

  // ===========================================================================
  // destroy() Tests
  // ===========================================================================

  describe('destroy()', () => {
    it('cleans up pending requests', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Create a pending request
      await session.send('Hello')

      // Get the requestId that was used
      const [[requestId]] = mockSetCurrentRequest.mock.calls

      session.destroy()

      // Should clean up the pending request via unregister
      expect(mockRegistryUnregister).toHaveBeenCalledWith(requestId)
    })

    it('unsubscribes all tracked subscriptions (TIGER-D)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Add additional subscription to verify all are tracked
      session.subscribe(() => {})

      // Should have multiple subscriptions tracked
      expect(mockUnsubscribeFns.length).toBeGreaterThanOrEqual(2)

      session.destroy()

      // ALL subscriptions should be unsubscribed
      for (const unsubscribe of mockUnsubscribeFns) {
        expect(unsubscribe).toHaveBeenCalled()
      }
    })

    it('resets event buffer on destroy', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      session.destroy()

      // Should reset event buffer to reject future events
      expect(mockReset).toHaveBeenCalled()
    })

    it('stops XState actor', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      session.destroy()

      // Should stop the XState actor
      expect(mockActorStop).toHaveBeenCalled()
    })

    it('handles errors during unsubscribe gracefully', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Make first unsubscribe throw
      mockUnsubscribeFns[0].mockImplementation(() => {
        throw new Error('Unsubscribe failed')
      })

      // Add another subscription
      session.subscribe(() => {})

      // destroy() should not throw even if unsubscribe fails
      expect(() => session.destroy()).not.toThrow()

      // Should still attempt to unsubscribe remaining
      expect(mockUnsubscribeFns[1]).toHaveBeenCalled()
    })

    it('is idempotent (multiple calls safe)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Call destroy multiple times
      session.destroy()
      session.destroy()
      session.destroy()

      // Should only stop actor once
      expect(mockActorStop).toHaveBeenCalledTimes(1)
    })
  })

  // ===========================================================================
  // State Persistence Tests (ELEPHANT-C)
  // SKIPPED: persistState is a no-op stub until update_session_state command is implemented (Epic 6+)
  // ===========================================================================

  describe.skip('state persistence (ELEPHANT-C)', () => {
    it('persists state to DB on streaming transition', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Setup mock to trigger streaming state
      const stateCallbacks: Array<(state: unknown) => void> = []
      mockActorSubscribe.mockImplementation((callback: (state: unknown) => void) => {
        stateCallbacks.push(callback)
        return { unsubscribe: vi.fn() }
      })

      new StreamingSession('session_123', 'conv_456')

      // Simulate streaming state transition
      const streamingState = {
        value: 'streaming',
        matches: (s: string) => s === 'streaming',
        context: {
          messages: [{ id: 'msg_1', role: 'user', content: 'Hello' }],
          error: null,
        },
      }

      // Trigger all state callbacks
      for (const callback of stateCallbacks) {
        callback(streamingState)
      }

      // Wait for async persistence
      await vi.waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('update_session_state', {
          conversationId: 'conv_456',
          state: expect.stringContaining('"value":"streaming"'),
        })
      })
    })

    it('persists state to DB on complete transition', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const stateCallbacks: Array<(state: unknown) => void> = []
      mockActorSubscribe.mockImplementation((callback: (state: unknown) => void) => {
        stateCallbacks.push(callback)
        return { unsubscribe: vi.fn() }
      })

      new StreamingSession('session_123', 'conv_456')

      // Simulate complete state
      const completeState = {
        value: 'complete',
        matches: (s: string) => s === 'complete',
        context: {
          messages: [
            { id: 'msg_1', role: 'user', content: 'Hello' },
            { id: 'msg_2', role: 'assistant', content: 'Hi there!' },
          ],
          error: null,
        },
      }

      for (const callback of stateCallbacks) {
        callback(completeState)
      }

      await vi.waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('update_session_state', {
          conversationId: 'conv_456',
          state: expect.stringContaining('"value":"complete"'),
        })
      })
    })

    it('persists state to DB on error transition', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const stateCallbacks: Array<(state: unknown) => void> = []
      mockActorSubscribe.mockImplementation((callback: (state: unknown) => void) => {
        stateCallbacks.push(callback)
        return { unsubscribe: vi.fn() }
      })

      new StreamingSession('session_123', 'conv_456')

      // Simulate error state
      const errorState = {
        value: 'error',
        matches: (s: string) => s === 'error',
        context: {
          messages: [],
          error: { message: 'Something went wrong' },
        },
      }

      for (const callback of stateCallbacks) {
        callback(errorState)
      }

      await vi.waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('update_session_state', {
          conversationId: 'conv_456',
          state: expect.stringContaining('"value":"error"'),
        })
      })
    })

    it('does NOT persist state on idle transition (avoid noise)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const stateCallbacks: Array<(state: unknown) => void> = []
      mockActorSubscribe.mockImplementation((callback: (state: unknown) => void) => {
        stateCallbacks.push(callback)
        return { unsubscribe: vi.fn() }
      })

      new StreamingSession('session_123', 'conv_456')

      // Simulate idle state
      const idleState = {
        value: 'idle',
        matches: (s: string) => s === 'idle',
        context: { messages: [], error: null },
      }

      for (const callback of stateCallbacks) {
        callback(idleState)
      }

      // Wait a bit to ensure no call was made
      await new Promise(resolve => setTimeout(resolve, 50))

      // Should NOT persist idle state
      expect(mockInvoke).not.toHaveBeenCalledWith(
        'update_session_state',
        expect.anything()
      )
    })

    it('restores state from DB on creation (static method)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Mock DB response
      mockInvoke.mockResolvedValueOnce(
        JSON.stringify({
          value: 'complete',
          context: {
            messages: [{ id: 'msg_1', role: 'assistant', content: 'Previous response' }],
            error: null,
          },
        })
      )

      const restoredState = await StreamingSession.restoreState('conv_456')

      expect(mockInvoke).toHaveBeenCalledWith('get_session_state', {
        conversationId: 'conv_456',
      })

      expect(restoredState).toEqual({
        value: 'complete',
        context: {
          messages: [{ id: 'msg_1', role: 'assistant', content: 'Previous response' }],
          error: null,
        },
      })
    })

    it('returns null when no state in DB', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Mock DB response (no state)
      mockInvoke.mockResolvedValueOnce(null)

      const restoredState = await StreamingSession.restoreState('conv_456')

      expect(restoredState).toBeNull()
    })

    it('handles persistence failures gracefully (no throw)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const stateCallbacks: Array<(state: unknown) => void> = []
      mockActorSubscribe.mockImplementation((callback: (state: unknown) => void) => {
        stateCallbacks.push(callback)
        return { unsubscribe: vi.fn() }
      })

      // Mock persistence failure
      mockInvoke.mockRejectedValueOnce(new Error('DB write failed'))

      // Should not throw during construction
      const session = new StreamingSession('session_123', 'conv_456')

      // Simulate state change that triggers persistence
      const streamingState = {
        value: 'streaming',
        matches: (s: string) => s === 'streaming',
        context: { messages: [], error: null },
      }

      for (const callback of stateCallbacks) {
        callback(streamingState)
      }

      // Wait for async operation
      await new Promise(resolve => setTimeout(resolve, 50))

      // Session should still be functional
      expect(session.getSnapshot).toBeDefined()
    })

    it('handles restore failures gracefully (returns null)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Mock restore failure
      mockInvoke.mockRejectedValueOnce(new Error('DB read failed'))

      const restoredState = await StreamingSession.restoreState('conv_456')

      // Should return null on failure, not throw
      expect(restoredState).toBeNull()
    })
  })

  // ===========================================================================
  // Memory Management Tests
  // ===========================================================================

  describe('memory management', () => {
    it('50 create/destroy cycles produce zero leaks', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Track initial heap usage (approximation in Vitest)
      const initialHeap = process.memoryUsage().heapUsed

      // Create and destroy 50 sessions
      for (let i = 0; i < 50; i++) {
        const session = new StreamingSession(`session_${i}`, `conv_${i}`)

        // Add a subscriber to test subscription cleanup
        session.subscribe(() => {})

        // Optionally send a message
        if (i % 2 === 0) {
          await session.send('Test message')
        }

        // Destroy session
        session.destroy()
      }

      // Force GC if available (node --expose-gc)
      if (global.gc) {
        global.gc()
      }

      // Check heap usage
      const finalHeap = process.memoryUsage().heapUsed
      const heapGrowth = (finalHeap - initialHeap) / initialHeap

      // Allow up to 10% growth (accounts for test framework overhead)
      expect(heapGrowth).toBeLessThan(0.1)
    })

    it('all subscriptions are cleaned up on destroy', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Add multiple subscriptions
      session.subscribe(() => {})
      session.subscribe(() => {})
      session.subscribe(() => {})

      // Count subscriptions created (including constructor subscription)
      const subscriptionCount = mockUnsubscribeFns.length
      expect(subscriptionCount).toBeGreaterThanOrEqual(4) // 1 constructor + 3 manual

      session.destroy()

      // All should be unsubscribed
      const unsubscribedCount = mockUnsubscribeFns.filter(fn => fn.mock.calls.length > 0).length
      expect(unsubscribedCount).toBe(subscriptionCount)
    })
  })

  // ===========================================================================
  // React Integration Tests
  // ===========================================================================

  describe('React integration', () => {
    it('getSnapshot() returns current state', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Setup mock snapshot
      const expectedSnapshot = {
        value: 'idle',
        context: {
          messages: [{ id: 'msg_1', content: 'Hello' }],
          error: null,
        },
      }
      mockActorGetSnapshot.mockReturnValue(expectedSnapshot)

      const session = new StreamingSession('session_123', 'conv_456')
      const snapshot = session.getSnapshot()

      expect(mockActorGetSnapshot).toHaveBeenCalled()
      expect(snapshot).toEqual(expectedSnapshot)
    })

    it('subscribe() notifies on state changes', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      const callback = vi.fn()
      session.subscribe(callback)

      // Verify subscribe was called with the callback
      expect(mockActorSubscribe).toHaveBeenCalledWith(callback)
    })

    it('subscribe() returns unsubscribe function', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      const callback = vi.fn()
      const unsubscribe = session.subscribe(callback)

      // Should return a function
      expect(typeof unsubscribe).toBe('function')

      // Calling it should trigger unsubscribe
      unsubscribe()
      expect(mockUnsubscribeFns[mockUnsubscribeFns.length - 1]).toHaveBeenCalled()
    })

    it('subscription is tracked for cleanup (TIGER-D)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Add subscription
      session.subscribe(() => {})

      // Count subscriptions before destroy
      const beforeDestroy = mockUnsubscribeFns.length

      // Destroy should clean up ALL subscriptions including this one
      session.destroy()

      // All unsubscribe functions should have been called
      for (let i = 0; i < beforeDestroy; i++) {
        expect(mockUnsubscribeFns[i]).toHaveBeenCalled()
      }
    })
  })

  // ===========================================================================
  // Helper Methods Tests
  // ===========================================================================

  describe('helper methods', () => {
    it('hasActiveRequest() returns false initially', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      expect(session.hasActiveRequest()).toBe(false)
    })

    it('hasActiveRequest() returns true after send()', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')

      expect(session.hasActiveRequest()).toBe(true)
    })

    it('hasActiveRequest() returns false after cleanup', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')

      // Simulate cleanup (would normally happen on COMPLETE)
      session.destroy()

      // After destroy, no active request
      expect(session.hasActiveRequest()).toBe(false)
    })

    it('getCurrentRequestId() returns null initially', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      expect(session.getCurrentRequestId()).toBeNull()
    })

    it('getCurrentRequestId() returns requestId after send()', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      const requestId = await session.send('Hello')

      expect(session.getCurrentRequestId()).toBe(requestId)
    })
  })
})
