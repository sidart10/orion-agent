/**
 * useMessageQueue - Hook Integration Tests for Message Queue
 * TDD RED Phase: Tests for queue-related properties on useStreamingMachineWrapper
 *
 * The streaming machine (Phase 1) already has queue infrastructure:
 *   context.pendingMessages, context.maxQueueSize, context.queueOverflow
 *   Events: CLEAR_QUEUE, REMOVE_FROM_QUEUE
 *
 * These tests verify that useStreamingMachineWrapper exposes the queue
 * properties in its return type (UseStreamingMachineReturn):
 *   - pendingMessages: QueuedMessage[]
 *   - queueSize: number
 *   - isQueueFull: boolean
 *   - queueOverflow: boolean
 *   - clearQueue: () => void
 *   - removeFromQueue: (messageId: string) => void
 *
 * Test IDs: HMQ-001 through HMQ-007
 *
 * All 7 tests MUST FAIL because these properties do not exist yet.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'

// =============================================================================
// Mocks
// =============================================================================

// Mock Tauri window detection
const mockTauriWindow = () => {
  Object.defineProperty(window, '__TAURI__', {
    value: {},
    writable: true,
    configurable: true,
  })
}

const clearTauriWindow = () => {
  delete (window as unknown as Record<string, unknown>).__TAURI__
}

// Mock StreamingSession snapshot — default idle state with queue fields
const mockStreamingSessionGetSnapshot = vi.fn().mockReturnValue({
  value: 'idle',
  context: {
    messages: [],
    error: null,
    toolUses: [],
    session: null,
    currentThinking: '',
    retryAttempt: 0,
    pendingUserMessage: null,
    sdkSessionId: null,
    pendingPermissions: new Map(),
    activityStream: [],
    subAgents: [],
    lastAgentId: null,
    streamingOutputTokens: 0,
    activeQuestion: null,
    // Queue fields (already exist in machine context)
    pendingMessages: [],
    maxQueueSize: 20,
    queueOverflow: false,
  },
})

const mockStreamingSessionSubscribe = vi.fn().mockImplementation((callback: (state: unknown) => void) => {
  callback(mockStreamingSessionGetSnapshot())
  return vi.fn() // unsubscribe
})

const mockStreamingSessionSend = vi.fn().mockResolvedValue('req_mock_queue')
const mockStreamingSessionDestroy = vi.fn()
const mockStreamingSessionCancel = vi.fn().mockResolvedValue(undefined)
const mockStreamingSessionRetry = vi.fn()
const mockStreamingSessionReset = vi.fn()
const mockStreamingSessionLoadMessages = vi.fn()
const mockStreamingSessionSetSdkSessionId = vi.fn()
const mockStreamingSessionSetProjectPath = vi.fn()
const mockStreamingSessionHasActiveRequest = vi.fn().mockReturnValue(false)
const mockStreamingSessionGetCurrentRequestId = vi.fn().mockReturnValue(null)
const mockStreamingSessionRestoreActivityStream = vi.fn()
const mockStreamingSessionSendPermissionResponse = vi.fn()
const mockStreamingSessionSendQuestionResponse = vi.fn()
const mockStreamingSessionSendQuestionAdvance = vi.fn()
// Queue action methods
const mockStreamingSessionClearQueue = vi.fn()
const mockStreamingSessionRemoveFromQueue = vi.fn()

class MockStreamingSession {
  sessionId: string
  conversationId: string

  constructor(sessionId: string, conversationId: string) {
    this.sessionId = sessionId
    this.conversationId = conversationId
  }

  send = mockStreamingSessionSend
  getSnapshot = mockStreamingSessionGetSnapshot
  subscribe = mockStreamingSessionSubscribe
  destroy = mockStreamingSessionDestroy
  hasActiveRequest = mockStreamingSessionHasActiveRequest
  getCurrentRequestId = mockStreamingSessionGetCurrentRequestId
  cancel = mockStreamingSessionCancel
  retry = mockStreamingSessionRetry
  reset = mockStreamingSessionReset
  loadMessages = mockStreamingSessionLoadMessages
  setRuntimeSessionId = mockStreamingSessionSetSdkSessionId
  setAccessMode = vi.fn()
  setModel = vi.fn()
  setEffort = vi.fn()
  setAgentSlug = vi.fn()
  setProjectPath = mockStreamingSessionSetProjectPath
  getRuntimeSessionId = vi.fn().mockReturnValue(null)
  resetSdkSession = vi.fn()
  restoreActivityStream = mockStreamingSessionRestoreActivityStream
  restoreContextTokens = vi.fn()
  getActorSnapshot = mockStreamingSessionGetSnapshot
  sendPermissionResponse = mockStreamingSessionSendPermissionResponse
  sendQuestionResponse = mockStreamingSessionSendQuestionResponse
  sendQuestionAdvance = mockStreamingSessionSendQuestionAdvance
  clearQueue = mockStreamingSessionClearQueue
  removeFromQueue = mockStreamingSessionRemoveFromQueue
  setSessionType = vi.fn()
  setActiveProjectName = vi.fn()
  setOnboardingDisplayName = vi.fn()
}

// Mock SessionManager
const mockGetOrCreateStreamingSession = vi.fn().mockImplementation(
  async (sessionId: string, conversationId: string) => {
    return new MockStreamingSession(sessionId, conversationId)
  }
)

vi.mock('@/lib/sdk/session-manager', () => ({
  SessionManager: vi.fn().mockImplementation(function() { return {
    getOrCreateStreamingSession: mockGetOrCreateStreamingSession,
    destroyStreamingSession: vi.fn().mockResolvedValue(undefined),
    getStreamingSession: vi.fn(),
    getStreamingSessionCount: vi.fn().mockReturnValue(0),
  }; }),
}))

vi.mock('@/lib/sdk/streaming-session', () => ({
  StreamingSession: MockStreamingSession,
}))

// Mock session store
const mockActiveSession = {
  id: 'orion-queue-test-session',
  sdkSessionId: 'sdk_queue_test',
  conversationId: 'conv_queue_test',
  displayName: 'Queue Test Session',
  type: 'adhoc' as const,
  lastActive: '2026-02-12T10:00:00Z',
  messageCount: 0,
  messages: [],
}

declare global {
  // eslint-disable-next-line no-var
  var mockQueueTestSessionState: {
    activeSession: typeof mockActiveSession | null
    activeSessionId: string | null
    updateActiveSessionTitle?: () => void
    setRecentSessions?: () => void
  }
}

globalThis.mockQueueTestSessionState = {
  activeSession: mockActiveSession,
  activeSessionId: mockActiveSession.id,
  updateActiveSessionTitle: vi.fn(),
  setRecentSessions: vi.fn(),
}

const mockUseSessionStore = Object.assign(
  vi.fn((selector?: (state: typeof globalThis.mockQueueTestSessionState) => unknown) => {
    const state = globalThis.mockQueueTestSessionState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => globalThis.mockQueueTestSessionState,
  }
)

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: mockUseSessionStore,
}))

// Mock project store
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: Object.assign(
    vi.fn(() => ({ allProjects: [] })),
    { getState: () => ({ allProjects: [] }) }
  ),
}))

// Mock command store
vi.mock('@/stores/commandStore', () => ({
  useCommandStore: Object.assign(
    vi.fn(() => ({})),
    { getState: () => ({}) }
  ),
}))

// Mock todo store
vi.mock('@/stores/todoStore', () => ({
  useTodoStore: Object.assign(
    vi.fn(() => ({})),
    { getState: () => ({ clear: vi.fn(), setItems: vi.fn() }) }
  ),
}))

// Mock IPC modules
vi.mock('@/lib/ipc/chat', () => ({
  chatSend: vi.fn().mockResolvedValue(undefined),
  chatCancel: vi.fn().mockResolvedValue(undefined),
  chatReady: vi.fn().mockResolvedValue(true),
  subscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
  getEventBuffer: vi.fn().mockReturnValue({ setCurrentRequest: vi.fn() }),
  resetEventBuffer: vi.fn(),
  sendMessage: vi.fn().mockResolvedValue(undefined),
  getConversationHandlers: () => new Map(),
  getSessionHandlers: () => new Map(),
  getSubscriptionRefCount: () => 0,
}))

vi.mock('@/lib/ipc/conversation', () => ({
  getOrCreateConversation: vi.fn().mockResolvedValue('conv_queue_test'),
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
  updateConversationTitle: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: (ts: number) => new Date(ts).toISOString(),
}))

vi.mock('@/lib/ipc/permission', () => ({
  respondToPermission: vi.fn().mockResolvedValue(undefined),
  saveToolMemory: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/ipc/question', () => ({
  respondToQuestion: vi.fn().mockResolvedValue(undefined),
  respondToQuestionBatch: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/hooks/useSessionLoader', () => ({
  RECENT_SESSIONS_LIMIT: 20,
}))

vi.mock('@/lib/sdk/title-generator', () => ({
  extractTitle: vi.fn().mockReturnValue('Test Title'),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: {
    getState: vi.fn().mockReturnValue({ accessMode: 'sandboxed', getAccessMode: () => 'sandboxed' }),
  },
}))


// =============================================================================
// Helper: Render Hook and Wait for Effect
// =============================================================================

async function renderAndWait() {
  const { useStreamingMachineWrapper } = await import(
    '@/hooks/useStreamingMachineWrapper'
  )

  const { result } = renderHook(() => useStreamingMachineWrapper())

  // Wait for async useEffect (session setup) to complete
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })

  return result
}

// =============================================================================
// Test Suite
// =============================================================================

describe('useStreamingMachineWrapper - Message Queue Integration (HMQ)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mockTauriWindow()

    globalThis.mockQueueTestSessionState = {
      activeSession: mockActiveSession,
      activeSessionId: mockActiveSession.id,
      updateActiveSessionTitle: vi.fn(),
      setRecentSessions: vi.fn(),
    }

    // Reset the singleton SessionManager between tests
    const { _resetSessionManagerForTesting } = await import('@/hooks/useStreamingMachineWrapper')
    _resetSessionManagerForTesting()
  })

  afterEach(() => {
    clearTauriWindow()
    cleanup()
  })

  // =========================================================================
  // HMQ-001: pendingMessages is exposed from hook return
  // =========================================================================

  it('HMQ-001: pendingMessages is exposed as an array from hook return', async () => {
    const result = await renderAndWait()

    // The hook return must include pendingMessages as an array
    expect(result.current.pendingMessages).toBeDefined()
    expect(Array.isArray(result.current.pendingMessages)).toBe(true)
    expect(result.current.pendingMessages).toEqual([])
  })

  // =========================================================================
  // HMQ-002: queueSize computed property returns queue length
  // =========================================================================

  it('HMQ-002: queueSize returns the length of pendingMessages', async () => {
    const result = await renderAndWait()

    // queueSize should be a number derived from pendingMessages.length
    expect(result.current.queueSize).toBeDefined()
    expect(typeof result.current.queueSize).toBe('number')
    expect(result.current.queueSize).toBe(0)
  })

  // =========================================================================
  // HMQ-003: isQueueFull computed correctly
  // =========================================================================

  it('HMQ-003: isQueueFull is false when queue is empty', async () => {
    const result = await renderAndWait()

    // isQueueFull should be a boolean
    expect(result.current.isQueueFull).toBeDefined()
    expect(typeof result.current.isQueueFull).toBe('boolean')
    expect(result.current.isQueueFull).toBe(false)
  })

  // =========================================================================
  // HMQ-004: clearQueue function exists
  // =========================================================================

  it('HMQ-004: clearQueue is a callable function', async () => {
    const result = await renderAndWait()

    expect(result.current.clearQueue).toBeDefined()
    expect(typeof result.current.clearQueue).toBe('function')
  })

  // =========================================================================
  // HMQ-005: removeFromQueue function exists
  // =========================================================================

  it('HMQ-005: removeFromQueue is a callable function accepting messageId', async () => {
    const result = await renderAndWait()

    expect(result.current.removeFromQueue).toBeDefined()
    expect(typeof result.current.removeFromQueue).toBe('function')
  })

  // =========================================================================
  // HMQ-006: queueOverflow boolean exposed
  // =========================================================================

  it('HMQ-006: queueOverflow is exposed as a boolean (false by default)', async () => {
    const result = await renderAndWait()

    expect(result.current.queueOverflow).toBeDefined()
    expect(typeof result.current.queueOverflow).toBe('boolean')
    expect(result.current.queueOverflow).toBe(false)
  })

  // =========================================================================
  // HMQ-007: Hook updates when queue changes
  // =========================================================================

  it('HMQ-007: hook reflects queue state changes from machine context', async () => {
    // Start with empty queue
    const result = await renderAndWait()
    expect(result.current.pendingMessages).toEqual([])
    expect(result.current.queueSize).toBe(0)

    // Simulate the machine context changing with queued messages
    const queuedMsg = {
      id: 'queued_abc123',
      content: 'Hello from the queue',
      timestamp: Date.now(),
    }

    // Update mock snapshot to include a queued message
    mockStreamingSessionGetSnapshot.mockReturnValue({
      value: 'streaming',
      context: {
        messages: [{ id: 'msg_1', role: 'user', content: 'First msg', timestamp: Date.now() }],
        error: null,
        toolUses: [],
        session: null,
        currentThinking: '',
        retryAttempt: 0,
        pendingUserMessage: null,
        sdkSessionId: 'sdk_queue_test',
        pendingPermissions: new Map(),
        activityStream: [],
        subAgents: [],
        lastAgentId: null,
        streamingOutputTokens: 0,
        activeQuestion: null,
        // Queue now has a message
        pendingMessages: [queuedMsg],
        maxQueueSize: 20,
        queueOverflow: false,
      },
    })

    // Re-trigger the subscription callback to simulate state update
    // The subscribe mock calls callback immediately; we need to simulate
    // the machine emitting a new state
    const subscribeCallback = mockStreamingSessionSubscribe.mock.calls[0]?.[0]
    expect(subscribeCallback).toBeDefined()
    await act(async () => {
      subscribeCallback(mockStreamingSessionGetSnapshot())
    })
    // The hook batches snapshot updates via requestAnimationFrame
    // (useStreamingSession.ts) — flush one frame before asserting.
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))

    // After state update, hook should reflect the new queue state
    expect(result.current.pendingMessages).toHaveLength(1)
    expect(result.current.pendingMessages[0]).toEqual(queuedMsg)
    expect(result.current.queueSize).toBe(1)
  })
})
