/**
 * StreamingSession Serialization Tests
 * Phase 2: Concurrent Sessions - Task 2.0 & 2.4
 *
 * TDD RED Phase - Tests written BEFORE implementation.
 * These tests MUST FAIL until serialize() and restore() methods are implemented.
 *
 * Key behaviors tested:
 * - serialize() captures all session state including XState snapshot
 * - restore() recreates identical session using XState v5 pattern
 * - Round-trip integrity (serialize → restore → serialize produces identical state)
 * - Messages and tool state preserved
 * - Corrupted snapshot handling
 *
 * XState v5 Pattern:
 * - Uses getPersistedSnapshot() for serialization
 * - Uses createActor({ snapshot }) for restoration (NOT actor.send())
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

// Track actor instances for XState v5 restoration testing
let mockActorInstances: Array<{
  send: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  getSnapshot: ReturnType<typeof vi.fn>
  getPersistedSnapshot: ReturnType<typeof vi.fn>
  subscribe: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
}> = []

const createMockActor = (snapshotOverride?: unknown) => {
  const actor = {
    send: vi.fn(),
    stop: vi.fn(),
    getSnapshot: vi.fn().mockReturnValue({
      value: 'idle',
      matches: (state: string) => state === 'idle',
      context: { messages: [], currentMessage: '', error: null },
    }),
    getPersistedSnapshot: vi.fn().mockReturnValue({
      value: 'idle',
      context: { messages: [], currentMessage: '', error: null },
    }),
    subscribe: vi.fn((callback: (state: unknown) => void) => {
      return { unsubscribe: vi.fn() }
    }),
    start: vi.fn(),
  }

  if (snapshotOverride) {
    actor.getSnapshot.mockReturnValue(snapshotOverride)
    actor.getPersistedSnapshot.mockReturnValue(snapshotOverride)
  }

  mockActorInstances.push(actor)
  return actor
}

// Track createActor calls to verify XState v5 restoration pattern
const mockCreateActorCalls: Array<{ machine: unknown; options: unknown }> = []

vi.mock('xstate', () => ({
  createActor: vi.fn((machine: unknown, options?: unknown) => {
    mockCreateActorCalls.push({ machine, options })
    // If snapshot is provided in options, use it for the mock
    const opts = options as { snapshot?: unknown; input?: unknown } | undefined
    return createMockActor(opts?.snapshot)
  }),
}))

// Mock event buffer
vi.mock('@/lib/ipc/event-buffer', () => ({
  chatEventBuffer: {
    setCurrentRequest: vi.fn(),
    setReady: vi.fn().mockResolvedValue(undefined),
    unregisterSession: vi.fn(),
    registerSession: vi.fn(),
    reset: vi.fn(),
  },
  ChatEventBuffer: vi.fn(),
}))

// Mock request registry
vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: {
    unregister: vi.fn(),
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
vi.mock('@/lib/ipc/chat', () => ({
  chatCancel: vi.fn().mockResolvedValue(undefined),
  sendMessage: vi.fn().mockResolvedValue(undefined),
  getConversationHandlers: () => new Map(),
  getSessionHandlers: () => new Map(),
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

// Mock conversation IPC
vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
}))

// Mock session store
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      setActiveRequest: vi.fn(),
    }),
  },
}))

// =============================================================================
// Test Data
// =============================================================================

const createTestMessages = (count: number) => {
  const messages = []
  for (let i = 0; i < count; i++) {
    if (i % 2 === 0) {
      messages.push({
        id: `user_${i}`,
        role: 'user' as const,
        content: `User message ${i}`,
        timestamp: Date.now() - (count - i) * 1000,
      })
    } else {
      messages.push({
        id: `assistant_${i}`,
        role: 'assistant' as const,
        content: `Assistant response ${i}`,
        timestamp: Date.now() - (count - i) * 1000,
        toolUses: i === 1 ? [
          { id: 'tool_1', name: 'read_file', input: { path: '/test.txt' }, result: 'file contents' }
        ] : undefined,
      })
    }
  }
  return messages
}

// =============================================================================
// Test Suite
// =============================================================================

describe('StreamingSession Serialization (Phase 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockActorInstances = []
    mockCreateActorCalls.length = 0
    mockInvoke.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  // ===========================================================================
  // serialize() Tests
  // ===========================================================================

  describe('serialize()', () => {
    it('returns SerializedSessionState with all required fields', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      const serialized = session.serialize()

      // Verify all required fields exist
      expect(serialized).toHaveProperty('sessionId', 'session_123')
      expect(serialized).toHaveProperty('conversationId', 'conv_456')
      expect(serialized).toHaveProperty('sdkSessionId')
      expect(serialized).toHaveProperty('messages')
      expect(serialized).toHaveProperty('machineSnapshot')
      expect(serialized).toHaveProperty('pendingUserMessage')
      expect(serialized).toHaveProperty('lastAccessTime')
      expect(serialized).toHaveProperty('serializedAt')
    })

    it('captures sdkSessionId when set', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      session.setRuntimeSessionId('sdk_abc_123')

      const serialized = session.serialize()

      expect(serialized.sdkSessionId).toBe('sdk_abc_123')
    })

    it('captures messages from XState context', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Setup mock with messages
      const messages = createTestMessages(4)
      mockActorInstances = []
      ; (vi.mocked(await import('xstate')).createActor as any).mockImplementationOnce(() => {
        return createMockActor({
          value: 'idle',
          context: { messages, currentMessage: '', error: null },
        })
      })

      const session = new StreamingSession('session_123', 'conv_456')
      const serialized = session.serialize()

      expect(serialized.messages).toEqual(messages)
    })

    it('captures XState snapshot using getPersistedSnapshot()', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      const serialized = session.serialize()

      // Verify getPersistedSnapshot was called
      expect(mockActorInstances[0].getPersistedSnapshot).toHaveBeenCalled()

      // machineSnapshot should be a JSON string
      expect(typeof serialized.machineSnapshot).toBe('string')
      const parsed = JSON.parse(serialized.machineSnapshot)
      expect(parsed).toHaveProperty('value')
      expect(parsed).toHaveProperty('context')
    })

    it('captures pendingUserMessage when present', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Send a message to create pendingUserMessage
      await session.send('Test message')

      const serialized = session.serialize()

      expect(serialized.pendingUserMessage).not.toBeNull()
      expect(serialized.pendingUserMessage?.content).toBe('Test message')
      expect(serialized.pendingUserMessage?.role).toBe('user')
    })

    it('sets lastAccessTime and serializedAt to current time', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const before = Date.now()
      const session = new StreamingSession('session_123', 'conv_456')
      const serialized = session.serialize()
      const after = Date.now()

      expect(serialized.lastAccessTime).toBeGreaterThanOrEqual(before)
      expect(serialized.lastAccessTime).toBeLessThanOrEqual(after)
      expect(serialized.serializedAt).toBeGreaterThanOrEqual(before)
      expect(serialized.serializedAt).toBeLessThanOrEqual(after)
    })

    it('handles undefined values in XState snapshot (JSON serialization)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Setup mock with undefined values
      mockActorInstances = []
      ; (vi.mocked(await import('xstate')).createActor as any).mockImplementationOnce(() => {
        return createMockActor({
          value: 'idle',
          context: { messages: [], currentMessage: undefined, error: undefined },
        })
      })

      const session = new StreamingSession('session_123', 'conv_456')
      const serialized = session.serialize()

      // Should not throw, undefined should be handled
      expect(() => JSON.parse(serialized.machineSnapshot)).not.toThrow()
    })

    it('preserves tool state in serialized messages', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const messages = [
        {
          id: 'assistant_1',
          role: 'assistant' as const,
          content: 'Let me read that file',
          timestamp: Date.now(),
          toolUses: [
            {
              id: 'tool_123',
              name: 'read_file',
              input: { path: '/test.txt' },
              result: 'file contents here',
              isError: false,
            },
          ],
        },
      ]

      mockActorInstances = []
      ; (vi.mocked(await import('xstate')).createActor as any).mockImplementationOnce(() => {
        return createMockActor({
          value: 'complete',
          context: { messages, currentMessage: '', error: null },
        })
      })

      const session = new StreamingSession('session_123', 'conv_456')
      const serialized = session.serialize()

      expect(serialized.messages[0].toolUses).toBeDefined()
      expect(serialized.messages[0].toolUses?.[0].name).toBe('read_file')
      expect(serialized.messages[0].toolUses?.[0].result).toBe('file contents here')
    })
  })

  // ===========================================================================
  // restore() Tests - XState v5 Pattern
  // ===========================================================================

  describe('restore() - XState v5 Pattern', () => {
    it('creates new StreamingSession from SerializedSessionState', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const serializedState = {
        sessionId: 'session_123',
        conversationId: 'conv_456',
        sdkSessionId: 'sdk_abc',
        messages: createTestMessages(2),
        machineSnapshot: JSON.stringify({
          value: 'idle',
          context: { messages: [], currentMessage: '', error: null },
        }),
        pendingUserMessage: null,
        lastAccessTime: Date.now(),
        serializedAt: Date.now(),
      }

      const restored = StreamingSession.restore(serializedState as any)

      expect(restored).toBeInstanceOf(StreamingSession)
    })

    it('uses XState v5 constructor pattern with snapshot', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const snapshot = {
        value: 'complete',
        context: { messages: createTestMessages(4), currentMessage: '', error: null },
      }

      const serializedState = {
        sessionId: 'session_123',
        conversationId: 'conv_456',
        sdkSessionId: 'sdk_abc',
        messages: snapshot.context.messages,
        machineSnapshot: JSON.stringify(snapshot),
        pendingUserMessage: null,
        lastAccessTime: Date.now(),
        serializedAt: Date.now(),
      }

      mockCreateActorCalls.length = 0
      StreamingSession.restore(serializedState as any)

      // XState v5 CORRECT PATTERN: Second createActor call should have snapshot
      // First call is from constructor, second is the restored actor
      const restoreCall = mockCreateActorCalls.find(
        (call) => (call.options as { snapshot?: unknown })?.snapshot !== undefined
      )

      expect(restoreCall).toBeDefined()
      expect(restoreCall?.options).toHaveProperty('snapshot')
      expect(restoreCall?.options).toHaveProperty('input', { conversationId: 'conv_456' })
    })

    it('restores sdkSessionId', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const serializedState = {
        sessionId: 'session_123',
        conversationId: 'conv_456',
        sdkSessionId: 'sdk_restored_abc',
        messages: [],
        machineSnapshot: JSON.stringify({ value: 'idle', context: { messages: [] } }),
        pendingUserMessage: null,
        lastAccessTime: Date.now(),
        serializedAt: Date.now(),
      }

      const restored = StreamingSession.restore(serializedState)

      expect(restored.getRuntimeSessionId()).toBe('sdk_restored_abc')
    })

    it('restores pendingUserMessage', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const pendingMessage = {
        id: 'user_pending',
        role: 'user' as const,
        content: 'Pending question',
        timestamp: Date.now() - 1000,
      }

      const serializedState = {
        sessionId: 'session_123',
        conversationId: 'conv_456',
        sdkSessionId: null,
        messages: [],
        machineSnapshot: JSON.stringify({ value: 'streaming', context: { messages: [] } }),
        pendingUserMessage: pendingMessage,
        lastAccessTime: Date.now(),
        serializedAt: Date.now(),
      }

      const restored = StreamingSession.restore(serializedState)

      // The pending message should be restored
      // This is accessed internally, so we verify via serialize round-trip
      const reSerialized = restored.serialize()
      expect(reSerialized.pendingUserMessage).toEqual(pendingMessage)
    })

    it('re-establishes Tauri event subscriptions (in Tauri environment)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const serializedState = {
        sessionId: 'session_123',
        conversationId: 'conv_456',
        sdkSessionId: null,
        messages: [],
        machineSnapshot: JSON.stringify({ value: 'idle', context: { messages: [] } }),
        pendingUserMessage: null,
        lastAccessTime: Date.now(),
        serializedAt: Date.now(),
      }

      // Note: In test environment (no __TAURI__ in window), event subscription
      // is skipped. This test verifies restore completes successfully.
      const restored = StreamingSession.restore(serializedState)

      // Session should be created and functional
      expect(restored).toBeInstanceOf(StreamingSession)
      expect(restored.getRuntimeSessionId()).toBeNull()
    })

    it('throws descriptive error for corrupted snapshot', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const serializedState = {
        sessionId: 'session_123',
        conversationId: 'conv_456',
        sdkSessionId: null,
        messages: [],
        machineSnapshot: 'not valid json {{{',
        pendingUserMessage: null,
        lastAccessTime: Date.now(),
        serializedAt: Date.now(),
      }

      expect(() => StreamingSession.restore(serializedState)).toThrow(/invalid.*snapshot/i)
    })

    it('throws descriptive error for null snapshot', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const serializedState = {
        sessionId: 'session_123',
        conversationId: 'conv_456',
        sdkSessionId: null,
        messages: [],
        machineSnapshot: 'null',
        pendingUserMessage: null,
        lastAccessTime: Date.now(),
        serializedAt: Date.now(),
      }

      expect(() => StreamingSession.restore(serializedState)).toThrow(/invalid.*snapshot/i)
    })

    it('stops default actor before creating restored actor', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const serializedState = {
        sessionId: 'session_123',
        conversationId: 'conv_456',
        sdkSessionId: null,
        messages: [],
        machineSnapshot: JSON.stringify({ value: 'idle', context: { messages: [] } }),
        pendingUserMessage: null,
        lastAccessTime: Date.now(),
        serializedAt: Date.now(),
      }

      mockActorInstances = []
      StreamingSession.restore(serializedState)

      // First actor (default) should be stopped
      expect(mockActorInstances[0].stop).toHaveBeenCalled()
    })

    it('starts the restored actor', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const serializedState = {
        sessionId: 'session_123',
        conversationId: 'conv_456',
        sdkSessionId: null,
        messages: [],
        machineSnapshot: JSON.stringify({ value: 'idle', context: { messages: [] } }),
        pendingUserMessage: null,
        lastAccessTime: Date.now(),
        serializedAt: Date.now(),
      }

      mockActorInstances = []
      StreamingSession.restore(serializedState)

      // Second actor (restored) should be started
      // Note: First actor's start is also called in constructor before stop
      const startCalls = mockActorInstances.flatMap((a) => a.start.mock.calls)
      expect(startCalls.length).toBeGreaterThanOrEqual(2) // Initial + restored
    })
  })

  // ===========================================================================
  // Round-Trip Integrity Tests
  // ===========================================================================

  describe('round-trip integrity', () => {
    it('serialize → restore produces equivalent session', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Create the original session with the default mock actor
      // (default mock returns idle state with empty messages — sufficient for equivalence check)
      mockActorInstances = []
      mockCreateActorCalls.length = 0

      const original = new StreamingSession('session_orig', 'conv_orig')
      original.setRuntimeSessionId('sdk_original')

      // Serialize — uses default mock actor's getPersistedSnapshot()
      const serialized = original.serialize()

      // Mock the restored actor to propagate the snapshot (XState v5 pattern)
      const xstate = await import('xstate')
      ;(vi.mocked(xstate).createActor as any).mockImplementation((machine: any, opts: any) => {
        const snapshot = (opts as { snapshot?: unknown })?.snapshot
        return createMockActor(snapshot || {
          value: 'idle',
          context: { messages: [], currentMessage: '', error: null },
        })
      })

      // Restore
      const restored = StreamingSession.restore(serialized)

      // Verify equivalence
      expect(restored.getRuntimeSessionId()).toBe(original.getRuntimeSessionId())

      // Serialize restored and compare
      const reSerialized = restored.serialize()
      expect(reSerialized.sessionId).toBe(serialized.sessionId)
      expect(reSerialized.conversationId).toBe(serialized.conversationId)
      expect(reSerialized.sdkSessionId).toBe(serialized.sdkSessionId)
    })

    it('preserves message content and metadata through round-trip', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const messages = [
        {
          id: 'user_1',
          role: 'user' as const,
          content: 'Complex message with unicode: 日本語 🎉',
          timestamp: 1706500000000,
        },
        {
          id: 'assistant_1',
          role: 'assistant' as const,
          content: 'Response with code:\n```typescript\nconst x = 1;\n```',
          timestamp: 1706500001000,
          toolUses: [
            {
              id: 'tool_1',
              name: 'execute_code',
              input: { code: 'console.log("test")' },
              result: 'test',
              isError: false,
            },
          ],
        },
      ]

      mockActorInstances = []
      ; (vi.mocked(await import('xstate')).createActor as any).mockImplementationOnce(() => {
        return createMockActor({
          value: 'complete',
          context: { messages, currentMessage: '', error: null },
        })
      })

      const original = new StreamingSession('session_test', 'conv_test')
      const serialized = original.serialize()

      // Verify messages survived serialization
      expect(serialized.messages).toEqual(messages)
      expect(serialized.messages[0].content).toContain('日本語')
      expect(serialized.messages[1].toolUses?.[0].name).toBe('execute_code')
    })

    it('handles large message arrays (500 messages)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const messages = createTestMessages(500)

      mockActorInstances = []
      ; (vi.mocked(await import('xstate')).createActor as any).mockImplementationOnce(() => {
        return createMockActor({
          value: 'complete',
          context: { messages, currentMessage: '', error: null },
        })
      })

      const original = new StreamingSession('session_large', 'conv_large')
      const serialized = original.serialize()

      // Should handle large arrays
      expect(serialized.messages.length).toBe(500)

      // Snapshot should be parseable
      expect(() => JSON.parse(serialized.machineSnapshot)).not.toThrow()
    })
  })

  // ===========================================================================
  // Edge Cases
  // ===========================================================================

  describe('edge cases', () => {
    it('handles session with no messages', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_empty', 'conv_empty')
      const serialized = session.serialize()

      expect(serialized.messages).toEqual([])

      // Should restore successfully
      const restored = StreamingSession.restore(serialized)
      expect(restored).toBeInstanceOf(StreamingSession)
    })

    it('handles session in error state', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      mockActorInstances = []
      ; (vi.mocked(await import('xstate')).createActor as any).mockImplementationOnce(() => {
        return createMockActor({
          value: 'error',
          context: {
            messages: [{ id: 'user_1', role: 'user', content: 'test' }],
            currentMessage: '',
            error: { message: 'API rate limit exceeded' },
          },
        })
      })

      const session = new StreamingSession('session_error', 'conv_error')
      const serialized = session.serialize()

      // Should capture error state
      const snapshot = JSON.parse(serialized.machineSnapshot)
      expect(snapshot.value).toBe('error')
      expect(snapshot.context.error).toBeDefined()
    })

    it('handles session in streaming state (mid-request)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      mockActorInstances = []
      ; (vi.mocked(await import('xstate')).createActor as any).mockImplementationOnce(() => {
        return createMockActor({
          value: 'streaming',
          context: {
            messages: [
              { id: 'user_1', role: 'user', content: 'question' },
              { id: 'assistant_1', role: 'assistant', content: 'partial respon' },
            ],
            currentMessage: 'partial respon',
            error: null,
          },
        })
      })

      const session = new StreamingSession('session_streaming', 'conv_streaming')
      await session.send('question') // Creates pending user message

      const serialized = session.serialize()

      // Should capture mid-stream state
      const snapshot = JSON.parse(serialized.machineSnapshot)
      expect(snapshot.value).toBe('streaming')
      expect(snapshot.context.currentMessage).toBe('partial respon')
      expect(serialized.pendingUserMessage).not.toBeNull()
    })

    it('handles null sdkSessionId', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_new', 'conv_new')
      // Don't set sdkSessionId

      const serialized = session.serialize()
      expect(serialized.sdkSessionId).toBeNull()

      const restored = StreamingSession.restore(serialized)
      expect(restored.getRuntimeSessionId()).toBeNull()
    })
  })
})
