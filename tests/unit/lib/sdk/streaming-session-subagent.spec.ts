/**
 * Streaming Session Subagent Handler Tests
 * Test IDs: SUB-001 to SUB-007
 *
 * TDD RED Phase: Tests for subagent event handling in streaming-session.ts
 *
 * These tests verify:
 * - StreamingSession wires onSubagentStart handler
 * - StreamingSession wires onSubagentComplete handler
 * - Handlers correctly filter by requestId
 * - Handlers send correct XState events
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock types for XState actor
interface MockActor {
  send: ReturnType<typeof vi.fn>
  getSnapshot: ReturnType<typeof vi.fn>
  subscribe: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
}

// Track what handlers were registered with subscribeToChatEvents
let capturedHandlers: Record<string, unknown> = {}
let mockActor: MockActor

describe('StreamingSession - Subagent Handlers', () => {
  // Mock unsubscribe functions
  const mockUnsubscribe = vi.fn()

  beforeEach(async () => {
    vi.resetModules()
    capturedHandlers = {}

    // Mock window.__TAURI__ to enable Tauri event subscription
    // Without this, setupTauriEventSubscription() returns early
    Object.defineProperty(globalThis, 'window', {
      value: { __TAURI__: {} },
      writable: true,
      configurable: true,
    })

    // Create mock actor
    mockActor = {
      send: vi.fn(),
      getSnapshot: vi.fn().mockReturnValue({
        context: {
          messages: [],
          activityStream: [],
        },
        value: 'idle',
      }),
      subscribe: vi.fn().mockReturnValue({ unsubscribe: vi.fn() }),
      start: vi.fn(),
      stop: vi.fn(),
    }

    // Mock xstate
    vi.doMock('xstate', () => ({
      createActor: vi.fn().mockReturnValue(mockActor),
    }))

    // Mock @tauri-apps/api/core
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: vi.fn().mockResolvedValue('mocked'),
    }))

    // Mock @tauri-apps/api/event
    vi.doMock('@tauri-apps/api/event', () => ({
      listen: vi.fn().mockResolvedValue(mockUnsubscribe),
    }))

    // Mock session store
    vi.doMock('@/stores/sessionStore', () => ({
      useSessionStore: {
        getState: vi.fn().mockReturnValue({
          setActiveRequest: vi.fn(),
        }),
      },
    }))

    // Mock request registry
    vi.doMock('@/lib/ipc/request-registry', () => ({
      requestRegistry: {
        register: vi.fn(),
        unregister: vi.fn(),
        getConversationId: vi.fn(),
      },
    }))

    // Mock event buffer - include all required methods
    vi.doMock('@/lib/ipc/event-buffer', () => ({
      chatEventBuffer: {
        setConversationId: vi.fn(),
        setCurrentRequest: vi.fn(),
        setReady: vi.fn(),
        markReady: vi.fn(),
        replay: vi.fn(),
      },
    }))

    // Mock conversation IPC
    vi.doMock('@/lib/ipc/conversation', () => ({
      saveConversationTurn: vi.fn().mockResolvedValue(undefined),
      getOrCreateConversation: vi.fn().mockResolvedValue('conv_mock'),
      isTauriEnvironment: vi.fn(() => false),
      formatTimestamp: vi.fn().mockReturnValue('2026-02-05T12:00:00Z'),
      getTodaysDailySession: vi.fn().mockResolvedValue(null),
      createSession: vi.fn().mockResolvedValue({ sessionId: 'ses_mock', conversationId: 'conv_mock' }),
      updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
      clearSdkSessionId: vi.fn().mockResolvedValue(undefined),
      updateConversationTitle: vi.fn().mockResolvedValue(undefined),
      onCompactBoundary: vi.fn().mockResolvedValue(() => {}),
      onCompacting: vi.fn().mockResolvedValue(() => {}),
      updateConversationProjectId: vi.fn().mockResolvedValue(undefined),
    }))

    // Mock streamingMachine
    vi.doMock('@/machines/streamingMachine', () => ({
      streamingMachine: {},
      ChatMessage: {},
    }))

    // Mock chat IPC - capture the handlers passed to subscribeToChatEvents
    vi.doMock('@/lib/ipc/chat', () => ({
      subscribeToChatEvents: vi.fn().mockImplementation(async (handlers) => {
        capturedHandlers = handlers
        return mockUnsubscribe
      }),
      sendMessage: vi.fn().mockResolvedValue({ requestId: 'req_test' }),
      chatCancel: vi.fn().mockResolvedValue(undefined),
    }))

    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    // Clean up window mock
    Object.defineProperty(globalThis, 'window', {
      value: undefined,
      writable: true,
      configurable: true,
    })
  })

  // ===========================================================================
  // SUB-001: Handler accepts onSubagentStart
  // ===========================================================================

  describe('SUB-001: Handler accepts onSubagentStart', () => {
    it('should wire onSubagentStart handler in subscribeToChatEvents call', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Create a session - this should subscribe to chat events
      new StreamingSession('session_test_001', 'conv_test_001')

      // Wait for async subscription
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Verify onSubagentStart handler was passed to subscribeToChatEvents
      expect(capturedHandlers).toHaveProperty('onSubagentStart')
      expect(typeof capturedHandlers.onSubagentStart).toBe('function')
    }, 15000)
  })

  // ===========================================================================
  // SUB-002: Handler accepts onSubagentComplete
  // ===========================================================================

  describe('SUB-002: Handler accepts onSubagentComplete', () => {
    it('should wire onSubagentComplete handler in subscribeToChatEvents call', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      // Create a session - this should subscribe to chat events
      new StreamingSession('conv_test_002', 'conv_test_002')

      // Wait for async subscription
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Verify onSubagentComplete handler was passed to subscribeToChatEvents
      expect(capturedHandlers).toHaveProperty('onSubagentComplete')
      expect(typeof capturedHandlers.onSubagentComplete).toBe('function')
    }, 15000)
  })

  // ===========================================================================
  // SUB-003: onSubagentStart sends SUBAGENT_START to actor
  // ===========================================================================

  describe('SUB-003: onSubagentStart sends SUBAGENT_START to actor', () => {
    it('should send SUBAGENT_START event to XState actor with correct payload', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('conv_test_003', 'conv_test_003')

      // Wait for async subscription
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Simulate sending a message to set the currentRequestId
      await session.send('test message')

      // Get the actual requestId that was generated
      const currentRequestId = session.getCurrentRequestId()
      expect(currentRequestId).toBeDefined()

      // Clear previous actor.send calls from the SEND event
      mockActor.send.mockClear()

      // Now trigger the onSubagentStart handler with the matching requestId
      const handler = capturedHandlers.onSubagentStart as (event: unknown) => void
      expect(handler).toBeDefined()

      handler({
        requestId: currentRequestId,
        conversationId: 'conv_test_003',
        toolId: 'tool_123',
        agentType: 'scout',
        description: 'Exploring codebase',
      })

      // Verify actor.send was called with SUBAGENT_START event
      expect(mockActor.send).toHaveBeenCalledWith({
        type: 'SUBAGENT_START',
        toolId: 'tool_123',
        agentType: 'scout',
        description: 'Exploring codebase',
        isBackground: false,
      })
    })

    it('should pass isBackground: true through to the SUBAGENT_START payload', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('conv_test_003b', 'conv_test_003b')
      await new Promise((resolve) => setTimeout(resolve, 10))
      await session.send('test message')

      const currentRequestId = session.getCurrentRequestId()
      expect(currentRequestId).toBeDefined()
      mockActor.send.mockClear()

      const handler = capturedHandlers.onSubagentStart as (event: unknown) => void
      expect(handler).toBeDefined()

      handler({
        requestId: currentRequestId,
        conversationId: 'conv_test_003b',
        toolId: 'tool_bg',
        agentType: 'scout',
        description: 'Background exploration',
        isBackground: true,
      })

      expect(mockActor.send).toHaveBeenCalledWith({
        type: 'SUBAGENT_START',
        toolId: 'tool_bg',
        agentType: 'scout',
        description: 'Background exploration',
        isBackground: true,
      })
    })
  })

  // ===========================================================================
  // SUB-004: onSubagentStart filters mismatched requestId
  // ===========================================================================

  describe('SUB-004: onSubagentStart filters mismatched requestId', () => {
    it('should ignore events with mismatched requestId', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('conv_test_004', 'conv_test_004')

      // Wait for async subscription
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Set up a current request
      await session.send('test message')

      // Verify we have a current request set
      const currentRequestId = session.getCurrentRequestId()
      expect(currentRequestId).toBeDefined()

      // Clear the send calls from message sending
      mockActor.send.mockClear()

      // Now trigger handler with WRONG requestId (doesn't match currentRequestId)
      const handler = capturedHandlers.onSubagentStart as (event: unknown) => void
      handler({
        requestId: 'req_WRONG', // Does not match currentRequestId
        conversationId: 'conv_test_004',
        toolId: 'tool_456',
        agentType: 'oracle',
        description: 'Should be filtered',
      })

      // actor.send should NOT have been called with SUBAGENT_START
      const subagentStartCalls = mockActor.send.mock.calls.filter(
        (call) => call[0]?.type === 'SUBAGENT_START'
      )
      expect(subagentStartCalls).toHaveLength(0)
    })
  })

  // ===========================================================================
  // SUB-005: onSubagentComplete sends SUBAGENT_COMPLETE to actor
  // ===========================================================================

  describe('SUB-005: onSubagentComplete sends SUBAGENT_COMPLETE to actor', () => {
    it('should send SUBAGENT_COMPLETE event to XState actor with correct payload', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('conv_test_005', 'conv_test_005')

      // Wait for async subscription
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Set up a current request
      await session.send('test message')

      // Get the actual requestId that was generated
      const currentRequestId = session.getCurrentRequestId()
      expect(currentRequestId).toBeDefined()

      // Clear send calls
      mockActor.send.mockClear()

      // Trigger onSubagentComplete handler with matching requestId
      const handler = capturedHandlers.onSubagentComplete as (event: unknown) => void
      expect(handler).toBeDefined()

      handler({
        requestId: currentRequestId,
        conversationId: 'conv_test_005',
        toolId: 'tool_789',
        agentId: 'agent_abc',
        sessionId: 'session_xyz',
        result: { summary: 'Found 5 files' },
        isError: false,
        durationMs: 1234,
      })

      // Verify actor.send was called with SUBAGENT_COMPLETE event
      expect(mockActor.send).toHaveBeenCalledWith({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_789',
        agentId: 'agent_abc',
        sessionId: 'session_xyz',
        isError: false,
        durationMs: 1234,
      })
    })
  })

  // ===========================================================================
  // SUB-006: onSubagentComplete filters mismatched requestId
  // ===========================================================================

  describe('SUB-006: onSubagentComplete filters mismatched requestId', () => {
    it('should ignore events with mismatched requestId', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('conv_test_006', 'conv_test_006')

      // Wait for async subscription
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Set up a current request
      await session.send('test message')

      // Verify we have a current request set
      const currentRequestId = session.getCurrentRequestId()
      expect(currentRequestId).toBeDefined()

      // Clear the send calls
      mockActor.send.mockClear()

      // Trigger handler with WRONG requestId (doesn't match currentRequestId)
      const handler = capturedHandlers.onSubagentComplete as (event: unknown) => void
      handler({
        requestId: 'req_WRONG_006', // Does not match currentRequestId
        conversationId: 'conv_test_006',
        toolId: 'tool_wrong',
        isError: false,
      })

      // actor.send should NOT have been called with SUBAGENT_COMPLETE
      const subagentCompleteCalls = mockActor.send.mock.calls.filter(
        (call) => call[0]?.type === 'SUBAGENT_COMPLETE'
      )
      expect(subagentCompleteCalls).toHaveLength(0)
    })
  })

  // ===========================================================================
  // SUB-007: onSubagentComplete handles optional fields
  // ===========================================================================

  describe('SUB-007: onSubagentComplete handles optional fields', () => {
    it('should handle missing agentId, sessionId, and durationMs', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('conv_test_007', 'conv_test_007')

      // Wait for async subscription
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Set up a current request
      await session.send('test message')

      // Get the actual requestId that was generated
      const currentRequestId = session.getCurrentRequestId()
      expect(currentRequestId).toBeDefined()

      // Clear send calls
      mockActor.send.mockClear()

      // Trigger handler with minimal payload (no optional fields)
      const handler = capturedHandlers.onSubagentComplete as (event: unknown) => void
      handler({
        requestId: currentRequestId,
        conversationId: 'conv_test_007',
        toolId: 'tool_minimal',
        isError: true,
        // No agentId, sessionId, durationMs
      })

      // Verify actor.send was called with undefined optional fields
      expect(mockActor.send).toHaveBeenCalledWith({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_minimal',
        agentId: undefined,
        sessionId: undefined,
        isError: true,
        durationMs: undefined,
      })
    })

    it('should pass through agentId and sessionId when present', async () => {
      const { StreamingSession } = await import('@/lib/sdk/streaming-session')

      const session = new StreamingSession('conv_test_007b', 'conv_test_007b')

      // Wait for async subscription
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Set up a current request
      await session.send('test message')

      // Get the actual requestId that was generated
      const currentRequestId = session.getCurrentRequestId()
      expect(currentRequestId).toBeDefined()

      // Clear send calls
      mockActor.send.mockClear()

      // Trigger handler with all optional fields present
      const handler = capturedHandlers.onSubagentComplete as (event: unknown) => void
      handler({
        requestId: currentRequestId,
        conversationId: 'conv_test_007b',
        toolId: 'tool_full',
        agentId: 'agent_full_123',
        sessionId: 'session_full_456',
        result: 'success',
        isError: false,
        durationMs: 5678,
      })

      // Verify all fields were passed through
      expect(mockActor.send).toHaveBeenCalledWith({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_full',
        agentId: 'agent_full_123',
        sessionId: 'session_full_456',
        isError: false,
        durationMs: 5678,
      })
    })
  })
})
