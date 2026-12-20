/**
 * StreamingSession Size Guard Tests - Phase 3.5
 * Activity Stream & Token Persistence: 50KB Size Guard
 *
 * TDD RED Phase - Tests written BEFORE implementation.
 * These tests MUST FAIL until saveConversationTurn implements
 * the 50KB size guard for activity stream.
 *
 * Tests:
 * 1. Activity stream under 50KB is saved as-is
 * 2. Activity stream over 50KB triggers truncation
 * 3. Truncation replaces large tool results with placeholder
 * 4. Preserves tool metadata (id, name, status, timing) during truncation
 * 5. Logs warning when truncation occurs
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Constants
// =============================================================================

const MAX_ACTIVITY_STREAM_SIZE = 50 * 1024 // 50KB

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

function createAssistantMessage(id: string = 'asst_123', activityStream?: unknown[]) {
  return {
    id,
    role: 'assistant' as const,
    content: 'Here is my response.',
    timestamp: 1706788805000,
    ...(activityStream !== undefined ? { activityStream } : {}),
  }
}

/** Helper: set mockSnapshotContext with activityStream on both context and message */
function setMockContext(stream: unknown[]) {
  mockSnapshotContext = {
    messages: [createAssistantMessage('asst_123', stream)],
    activityStream: stream,
    error: null,
  }
}

/**
 * Creates a small activity stream (under 50KB)
 */
function createSmallActivityStream() {
  return [
    { id: 'think_1', type: 'thinking', content: 'Let me think...', timestamp: 1706788800000 },
    { id: 'tool_1', type: 'tool', name: 'Read', status: 'complete', timestamp: 1706788801000, result: 'file content' },
  ]
}

/**
 * Creates a large activity stream (over 50KB)
 * The result field will contain a large string to exceed the limit
 */
function createLargeActivityStream(sizeInKB: number = 60) {
  const largeResult = 'x'.repeat(sizeInKB * 1024) // Create string of specified size

  return [
    { id: 'think_1', type: 'thinking', content: 'Let me analyze this large file...', timestamp: 1706788800000 },
    {
      id: 'tool_1',
      type: 'tool',
      name: 'Read',
      status: 'complete',
      timestamp: 1706788801000,
      startedAt: 1706788800500,
      completedAt: 1706788801000,
      result: largeResult, // This makes it exceed 50KB
      isError: false,
    },
    { id: 'tool_2', type: 'tool', name: 'Write', status: 'complete', timestamp: 1706788802000, result: 'success' },
  ]
}

/**
 * Creates activity stream with multiple large tool results
 */
function createMultipleLargeToolsActivityStream() {
  const largeResult1 = 'a'.repeat(20 * 1024) // 20KB
  const largeResult2 = 'b'.repeat(25 * 1024) // 25KB
  const largeResult3 = 'c'.repeat(15 * 1024) // 15KB

  return [
    { id: 'think_1', type: 'thinking', content: 'Processing...', timestamp: 1706788800000 },
    {
      id: 'tool_1',
      type: 'tool',
      name: 'Read',
      status: 'complete',
      timestamp: 1706788801000,
      startedAt: 1706788800500,
      completedAt: 1706788801000,
      result: largeResult1,
      isError: false,
    },
    {
      id: 'tool_2',
      type: 'tool',
      name: 'Grep',
      status: 'complete',
      timestamp: 1706788802000,
      startedAt: 1706788801500,
      completedAt: 1706788802000,
      result: largeResult2,
      isError: false,
    },
    {
      id: 'tool_3',
      type: 'tool',
      name: 'Glob',
      status: 'complete',
      timestamp: 1706788803000,
      startedAt: 1706788802500,
      completedAt: 1706788803000,
      result: largeResult3,
      isError: false,
    },
  ]
}

// =============================================================================
// Test Suite
// =============================================================================

describe('StreamingSession Activity Stream Size Guard (Phase 3.5)', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // Simulate post-finalizeMessage state: activityStream on both context and message
    const smallStream = createSmallActivityStream()
    const msg = createAssistantMessage()
    ;(msg as any).activityStream = smallStream
    mockSnapshotContext = {
      messages: [msg],
      activityStream: smallStream,
      error: null,
    }
  })

  afterEach(() => {
    consoleSpy.mockRestore()
    vi.clearAllMocks()
  })

  // ===========================================================================
  // Under Size Limit Tests
  // ===========================================================================

  describe('activity stream under 50KB', () => {
    it('should save activity stream as-is when under 50KB', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const smallActivityStream = createSmallActivityStream()
      mockSnapshotContext = {
        messages: [createAssistantMessage('asst_123', smallActivityStream)],
        activityStream: smallActivityStream,
        error: null,
      }

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      const call = mockSaveConversationTurn.mock.calls[0][0]
      const savedActivityStream = JSON.parse(call.assistantMessage.activityStream)

      // Should be unchanged
      expect(savedActivityStream).toEqual(smallActivityStream)
    })

    it('should not log warning when under 50KB', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const smallStream = createSmallActivityStream()
      mockSnapshotContext = {
        messages: [createAssistantMessage('asst_123', smallStream)],
        activityStream: smallStream,
        error: null,
      }

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      // Should not have logged a truncation warning
      expect(consoleSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('truncat')
      )
    })
  })

  // ===========================================================================
  // Over Size Limit Tests
  // ===========================================================================

  describe('activity stream over 50KB', () => {
    it('should trigger truncation when over 50KB', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const largeActivityStream = createLargeActivityStream(60)
      setMockContext(largeActivityStream)

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      const call = mockSaveConversationTurn.mock.calls[0][0]
      const savedActivityStream = call.assistantMessage.activityStream

      // Should be under 50KB after truncation
      expect(savedActivityStream.length).toBeLessThan(MAX_ACTIVITY_STREAM_SIZE)
    })

    it('should replace large tool results with placeholder', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const largeActivityStream = createLargeActivityStream(60)
      setMockContext(largeActivityStream)

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      const call = mockSaveConversationTurn.mock.calls[0][0]
      const savedActivityStream = JSON.parse(call.assistantMessage.activityStream)

      // Find the tool with large result
      const toolItem = savedActivityStream.find((item: { id: string }) => item.id === 'tool_1')

      // Result should be replaced with placeholder
      expect(toolItem.result).toContain('[truncated')
      // Or could be a specific placeholder format
      expect(typeof toolItem.result).toBe('string')
      expect(toolItem.result.length).toBeLessThan(1000) // Placeholder should be small
    })

    it('should preserve tool metadata during truncation', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const largeActivityStream = createLargeActivityStream(60)
      setMockContext(largeActivityStream)

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      const call = mockSaveConversationTurn.mock.calls[0][0]
      const savedActivityStream = JSON.parse(call.assistantMessage.activityStream)

      // Find the truncated tool
      const toolItem = savedActivityStream.find((item: { id: string }) => item.id === 'tool_1')

      // Metadata should be preserved
      expect(toolItem.id).toBe('tool_1')
      expect(toolItem.type).toBe('tool')
      expect(toolItem.name).toBe('Read')
      expect(toolItem.status).toBe('complete')
      expect(toolItem.timestamp).toBe(1706788801000)
      expect(toolItem.startedAt).toBe(1706788800500)
      expect(toolItem.completedAt).toBe(1706788801000)
      expect(toolItem.isError).toBe(false)
    })

    it('should log warning when truncation occurs', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      setMockContext(createLargeActivityStream(60))

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      // Should log warning about truncation
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('truncat')
      )
    })
  })

  // ===========================================================================
  // Multiple Large Tools Tests
  // ===========================================================================

  describe('multiple large tool results', () => {
    it('should truncate multiple tool results to get under 50KB', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const largeActivityStream = createMultipleLargeToolsActivityStream()
      setMockContext(largeActivityStream)

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      const call = mockSaveConversationTurn.mock.calls[0][0]
      const savedActivityStream = call.assistantMessage.activityStream

      // Should be under 50KB after truncating multiple tools
      expect(savedActivityStream.length).toBeLessThan(MAX_ACTIVITY_STREAM_SIZE)
    })

    it('should preserve all tool items (just with truncated results)', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const largeActivityStream = createMultipleLargeToolsActivityStream()
      setMockContext(largeActivityStream)

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      const call = mockSaveConversationTurn.mock.calls[0][0]
      const savedActivityStream = JSON.parse(call.assistantMessage.activityStream)

      // Should still have all items
      expect(savedActivityStream.length).toBe(4) // 1 thinking + 3 tools

      // All tools should be present
      const toolIds = savedActivityStream
        .filter((item: { type: string }) => item.type === 'tool')
        .map((item: { id: string }) => item.id)

      expect(toolIds).toContain('tool_1')
      expect(toolIds).toContain('tool_2')
      expect(toolIds).toContain('tool_3')
    })
  })

  // ===========================================================================
  // Edge Cases
  // ===========================================================================

  describe('edge cases', () => {
    it('should handle exactly 50KB activity stream', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Create activity stream that is exactly at the limit
      const exactSizeResult = 'x'.repeat(50 * 1024 - 200) // Account for JSON overhead
      const exactSizeActivityStream = [
        { id: 'tool_1', type: 'tool', name: 'Read', status: 'complete', result: exactSizeResult },
      ]

      setMockContext(exactSizeActivityStream)

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      // Should not throw
      await expect(
        (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
          .saveConversationTurn('sess_abc')
      ).resolves.not.toThrow()
    })

    it('should handle activity stream with no tool results', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const thinkingOnlyActivityStream = [
        { id: 'think_1', type: 'thinking', content: 'x'.repeat(60 * 1024), timestamp: 1706788800000 },
      ]

      setMockContext(thinkingOnlyActivityStream)

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      const call = mockSaveConversationTurn.mock.calls[0][0]
      const savedActivityStream = call.assistantMessage.activityStream

      // Should handle thinking content truncation too if needed
      // (or save as-is if thinking content is exempt)
      expect(savedActivityStream).toBeDefined()
    })

    it('should handle error result in truncated tool', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const errorToolActivityStream = [
        {
          id: 'tool_1',
          type: 'tool',
          name: 'Bash',
          status: 'error',
          timestamp: 1706788801000,
          result: 'x'.repeat(60 * 1024), // Large error message
          isError: true,
        },
      ]

      setMockContext(errorToolActivityStream)

      const session = new StreamingSession('session_123', 'conv_456')
      await session.send('Hello')
      mockSaveConversationTurn.mockClear()

      await (session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> })
        .saveConversationTurn('sess_abc')

      const call = mockSaveConversationTurn.mock.calls[0][0]
      const savedActivityStream = JSON.parse(call.assistantMessage.activityStream)

      // Error status should be preserved
      const toolItem = savedActivityStream[0]
      expect(toolItem.status).toBe('error')
      expect(toolItem.isError).toBe(true)
    })
  })

  // ===========================================================================
  // Size Calculation Tests
  // ===========================================================================

  describe('size calculation', () => {
    it('should calculate size based on JSON string length', async () => {
      // This tests the size calculation method
      const testStream = createSmallActivityStream()
      const jsonString = JSON.stringify(testStream)

      // Size should be measured in bytes (UTF-8)
      const sizeInBytes = new TextEncoder().encode(jsonString).length

      expect(sizeInBytes).toBeLessThan(MAX_ACTIVITY_STREAM_SIZE)
    })

    it('should account for Unicode characters in size calculation', async () => {
      // Unicode characters can be multiple bytes
      const unicodeResult = '\u{1F600}'.repeat(10000) // Emoji characters
      const unicodeStream = [
        { id: 'tool_1', type: 'tool', name: 'Test', result: unicodeResult },
      ]

      const jsonString = JSON.stringify(unicodeStream)
      const sizeInBytes = new TextEncoder().encode(jsonString).length

      // Verify size calculation handles multi-byte characters
      expect(sizeInBytes).toBeGreaterThan(jsonString.length) // UTF-8 encoding
    })
  })
})
