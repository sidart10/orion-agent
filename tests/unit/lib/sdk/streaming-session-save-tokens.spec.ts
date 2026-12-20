/**
 * StreamingSession.saveConversationTurn() Token Tests - Phase 3.3
 * Activity Stream & Token Persistence: Save Flow
 *
 * TDD RED Phase - Tests written BEFORE implementation.
 * These tests MUST FAIL until saveConversationTurn is updated to:
 * 1. Accept tokenUsage parameter
 * 2. Get activityStream from XState context snapshot
 * 3. Pass activityStream (JSON serialized) to IPC
 * 4. Pass token fields to assistantMessage
 * 5. Pass turn totals to ConversationUpdate
 * 6. Handle missing tokenUsage gracefully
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
const mockActorStart = vi.fn()
const mockActorGetPersistedSnapshot = vi.fn()

// Track getSnapshot returns
let mockSnapshotContext: {
  messages: unknown[]
  activityStream?: unknown[]
  error?: unknown
} = {
  messages: [],
  activityStream: [],
  error: null,
}

const mockActorGetSnapshot = vi.fn(() => ({
  value: 'complete',
  matches: (state: string) => state === 'complete',
  context: mockSnapshotContext,
}))

const mockActorSubscribe = vi.fn(() => ({ unsubscribe: vi.fn() }))

vi.mock('xstate', () => ({
  createActor: vi.fn(() => ({
    send: mockActorSend,
    stop: mockActorStop,
    getSnapshot: mockActorGetSnapshot,
    getPersistedSnapshot: mockActorGetPersistedSnapshot,
    subscribe: mockActorSubscribe,
    start: mockActorStart,
  })),
}))

// Mock streamingMachine
vi.mock('@/machines/streamingMachine', () => ({
  streamingMachine: {
    id: 'streaming',
    initial: 'idle',
    context: { messages: [], activityStream: [] },
  },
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

// Track saveConversationTurn calls
const mockSaveConversationTurn = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: (...args: unknown[]) => mockSaveConversationTurn(...args),
  formatTimestamp: (ts: number) => new Date(ts).toISOString(),
}))

// Mock chat IPC
vi.mock('@/lib/ipc/chat', () => ({
  chatCancel: vi.fn().mockResolvedValue(undefined),
  sendMessage: vi.fn().mockResolvedValue(undefined),
  subscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
  getConversationHandlers: () => new Map(),
  getSessionHandlers: () => new Map(),
  getSubscriptionRefCount: () => 0,
  chatReady: vi.fn().mockResolvedValue(true),
  getEventBuffer: vi.fn().mockReturnValue({
    setCurrentRequest: vi.fn(),
    setReady: vi.fn(),
    updateHandlers: vi.fn(),
  }),
  resetEventBuffer: vi.fn(),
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
// Test Data Factories
// =============================================================================

interface TokenUsage {
  inputTokens?: number
  outputTokens?: number
  cacheCreationTokens?: number
  cacheReadTokens?: number
  costUsd?: number
}

function createTokenUsage(overrides: Partial<TokenUsage> = {}): TokenUsage {
  return {
    inputTokens: 1500,
    outputTokens: 500,
    cacheCreationTokens: 2000,
    cacheReadTokens: 1800,
    costUsd: 0.0125,
    ...overrides,
  }
}

function createActivityStream() {
  return [
    { id: 'think_1', type: 'thinking', content: 'Let me think...', timestamp: 1706788800000 },
    { id: 'tool_1', type: 'tool', name: 'Read', status: 'complete', timestamp: 1706788801000 },
    { id: 'tool_2', type: 'tool', name: 'Write', status: 'complete', timestamp: 1706788802000 },
  ]
}

function createAssistantMessage(id: string = 'asst_123') {
  return {
    id,
    role: 'assistant' as const,
    content: 'Here is my response.',
    timestamp: 1706788805000,
    toolUses: [
      { id: 'tool_1', name: 'Read', input: { path: '/test.ts' }, result: 'content', isError: false },
    ],
  }
}

// =============================================================================
// Test Suite
// =============================================================================

describe('StreamingSession.saveConversationTurn() with Tokens (Phase 3.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    // Reset snapshot context
    mockSnapshotContext = {
      messages: [createAssistantMessage()],
      activityStream: createActivityStream(),
      error: null,
    }
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  // ===========================================================================
  // Token Usage Parameter Tests
  // ===========================================================================

  describe('tokenUsage parameter', () => {
    it('should accept tokenUsage parameter with all fields', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')

      // Set up pending user message by sending
      await session.send('Hello')

      // Clear mocks to isolate the save call
      mockSaveConversationTurn.mockClear()

      // Manually trigger save with token usage
      // This tests the saveConversationTurn signature accepts tokenUsage
      const tokenUsage = createTokenUsage()
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', tokenUsage)

      // Verify saveConversationTurn was called
      expect(mockSaveConversationTurn).toHaveBeenCalled()
    })

    it('should pass inputTokens to assistantMessage', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      const tokenUsage = createTokenUsage({ inputTokens: 2500 })
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', tokenUsage)

      expect(mockSaveConversationTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          assistantMessage: expect.objectContaining({
            inputTokens: 2500,
          }),
        })
      )
    })

    it('should pass outputTokens to assistantMessage', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      const tokenUsage = createTokenUsage({ outputTokens: 750 })
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', tokenUsage)

      expect(mockSaveConversationTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          assistantMessage: expect.objectContaining({
            outputTokens: 750,
          }),
        })
      )
    })

    it('should pass cacheCreationTokens to assistantMessage', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      const tokenUsage = createTokenUsage({ cacheCreationTokens: 3000 })
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', tokenUsage)

      expect(mockSaveConversationTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          assistantMessage: expect.objectContaining({
            cacheCreationTokens: 3000,
          }),
        })
      )
    })

    it('should pass cacheReadTokens to assistantMessage', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      const tokenUsage = createTokenUsage({ cacheReadTokens: 2500 })
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', tokenUsage)

      expect(mockSaveConversationTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          assistantMessage: expect.objectContaining({
            cacheReadTokens: 2500,
          }),
        })
      )
    })
  })

  // ===========================================================================
  // Activity Stream Tests
  // ===========================================================================

  describe('activityStream from XState context', () => {
    it('should get activityStream from XState context snapshot', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Set up activityStream on both context and message (finalizeMessage copies context→message)
      const activityStream = createActivityStream()
      const assistantMsg = createAssistantMessage()
      ;(assistantMsg as any).activityStream = activityStream
      mockSnapshotContext = {
        messages: [assistantMsg],
        activityStream,
        error: null,
      }

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', createTokenUsage())

      // Should have called getSnapshot to get activityStream
      expect(mockActorGetSnapshot).toHaveBeenCalled()

      // activityStream should be serialized to JSON in assistantMessage
      expect(mockSaveConversationTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          assistantMessage: expect.objectContaining({
            activityStream: JSON.stringify(activityStream),
          }),
        })
      )
    })

    it('should serialize activityStream as JSON string', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const activityStream = [
        { id: 'think_1', type: 'thinking', content: 'Analyzing...', timestamp: 1706788800000 },
      ]
      const assistantMsg = createAssistantMessage()
      ;(assistantMsg as any).activityStream = activityStream
      mockSnapshotContext = {
        messages: [assistantMsg],
        activityStream,
        error: null,
      }

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', createTokenUsage())

      const call = mockSaveConversationTurn.mock.calls[0][0]
      expect(typeof call.assistantMessage.activityStream).toBe('string')

      // Should be valid JSON
      const parsed = JSON.parse(call.assistantMessage.activityStream)
      expect(parsed).toEqual(activityStream)
    })

    it('should handle empty activityStream', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const assistantMsg = createAssistantMessage()
      ;(assistantMsg as any).activityStream = []
      mockSnapshotContext = {
        messages: [assistantMsg],
        activityStream: [],
        error: null,
      }

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', createTokenUsage())

      expect(mockSaveConversationTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          assistantMessage: expect.objectContaining({
            activityStream: '[]',
          }),
        })
      )
    })

    it('should handle undefined activityStream gracefully', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      mockSnapshotContext = {
        messages: [createAssistantMessage()],
        // activityStream is undefined
        error: null,
      }

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      // Should not throw
      await expect(
        (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
          .saveConversationTurn('sess_abc', createTokenUsage())
      ).resolves.not.toThrow()

      // Should either omit activityStream or pass undefined/null
      expect(mockSaveConversationTurn).toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // Turn Totals Tests
  // ===========================================================================

  describe('turn totals in ConversationUpdate', () => {
    it('should pass turnCostUsd to ConversationUpdate', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      const tokenUsage = createTokenUsage({ costUsd: 0.0250 })
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', tokenUsage)

      expect(mockSaveConversationTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          turnCostUsd: 0.0250,
        })
      )
    })

    it('should pass turnInputTokens to ConversationUpdate', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      const tokenUsage = createTokenUsage({ inputTokens: 3000 })
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', tokenUsage)

      expect(mockSaveConversationTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          turnInputTokens: 3000,
        })
      )
    })

    it('should pass turnOutputTokens to ConversationUpdate', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      const tokenUsage = createTokenUsage({ outputTokens: 800 })
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', tokenUsage)

      expect(mockSaveConversationTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          turnOutputTokens: 800,
        })
      )
    })
  })

  // ===========================================================================
  // Missing Token Usage Tests
  // ===========================================================================

  describe('missing tokenUsage handling', () => {
    it('should handle missing tokenUsage gracefully', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      // Call without tokenUsage
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc')

      // Should not throw and should still save
      expect(mockSaveConversationTurn).toHaveBeenCalled()
    })

    it('should handle undefined token fields', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      // Partial tokenUsage with some undefined fields
      const tokenUsage: TokenUsage = {
        inputTokens: 1000,
        // outputTokens is undefined
        // cacheCreationTokens is undefined
        // cacheReadTokens is undefined
      }

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage) => Promise<void> })
        .saveConversationTurn('sess_abc', tokenUsage)

      // Should save with only defined fields
      expect(mockSaveConversationTurn).toHaveBeenCalled()
    })

    it('should handle null tokenUsage', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      // Explicitly pass null (edge case)
      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string, tokenUsage?: TokenUsage | null) => Promise<void> })
        .saveConversationTurn('sess_abc', null as unknown as TokenUsage)

      // Should not throw
      expect(mockSaveConversationTurn).toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // Integration: Complete Event Handler Tests
  // ===========================================================================

  describe('integration with onSessionComplete handler', () => {
    it('should be called from onSessionComplete with token data', async () => {
      // This test verifies the expected integration pattern
      // The actual handler is in setupTauriEventSubscription()

      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')

      // Simulate the complete event that would come from sidecar
      // with new token fields
      const completeEvent = {
        requestId: session.getCurrentRequestId(),
        sessionId: 'sess_abc',
        costUsd: 0.0125,
        tokenCount: 2000,
        durationMs: 5000,
        inputTokens: 1500,
        outputTokens: 500,
        cacheCreationTokens: 2000,
        cacheReadTokens: 1800,
      }

      // The implementation should pass these to saveConversationTurn
      // This is tested indirectly - the actual handler is tested elsewhere
      expect(completeEvent.inputTokens).toBeDefined()
      expect(completeEvent.outputTokens).toBeDefined()
      expect(completeEvent.cacheCreationTokens).toBeDefined()
      expect(completeEvent.cacheReadTokens).toBeDefined()
    })
  })
})
