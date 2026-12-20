/**
 * useStreamingMachineWrapper Tiered Storage Tests
 * Phase 2: Concurrent Sessions - Task 2.6
 *
 * TDD Tests for Phase 2 tiered storage behavior:
 * - No explicit destroy on session switch (LRU handles demotion)
 * - SessionManager.getOrCreateStreamingSession() handles tier promotion
 * - Background streaming continues (TIGER-9)
 *
 * Key behavior changes from Phase 1:
 * - Phase 1: destroyStreamingSession() called on switch for idle sessions
 * - Phase 2: Let SessionManager LRU decide when to demote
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

// Mock StreamingSession
const mockStreamingSessionSend = vi.fn().mockResolvedValue('req_mock_123')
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
  },
})
const mockStreamingSessionSubscribe = vi.fn().mockImplementation((callback: (state: unknown) => void) => {
  callback(mockStreamingSessionGetSnapshot())
  return vi.fn() // unsubscribe function
})
const mockStreamingSessionDestroy = vi.fn()
const mockStreamingSessionCancel = vi.fn().mockResolvedValue(undefined)
const mockStreamingSessionRetry = vi.fn()
const mockStreamingSessionReset = vi.fn()
const mockStreamingSessionLoadMessages = vi.fn()
const mockStreamingSessionSetSdkSessionId = vi.fn()
const mockStreamingSessionHasActiveRequest = vi.fn().mockReturnValue(false)
const mockStreamingSessionGetCurrentRequestId = vi.fn().mockReturnValue(null)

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
  getRuntimeSessionId = vi.fn().mockReturnValue(null)
  resetSdkSession = vi.fn()
  setAccessMode = vi.fn()
  setModel = vi.fn()
  setEffort = vi.fn()
  setAgentSlug = vi.fn()
  setProjectPath = vi.fn()
  restoreActivityStream = vi.fn()
  restoreContextTokens = vi.fn()
  getActorSnapshot = mockStreamingSessionGetSnapshot
  setSessionType = vi.fn()
  setActiveProjectName = vi.fn()
  setOnboardingDisplayName = vi.fn()
}

// Track all created sessions
const createdSessions = new Map<string, MockStreamingSession>()

// Mock SessionManager
const mockGetOrCreateStreamingSession = vi.fn().mockImplementation(
  async (sessionId: string, conversationId: string) => {
    const session = new MockStreamingSession(sessionId, conversationId)
    createdSessions.set(sessionId, session)
    return session
  }
)

const mockDestroyStreamingSession = vi.fn().mockResolvedValue(undefined)
const mockGetStreamingSession = vi.fn().mockImplementation((sessionId: string) => {
  return createdSessions.get(sessionId)
})

vi.mock('@/lib/sdk/session-manager', () => ({
  SessionManager: vi.fn().mockImplementation(function() { return {
    getOrCreateStreamingSession: mockGetOrCreateStreamingSession,
    destroyStreamingSession: mockDestroyStreamingSession,
    getStreamingSession: mockGetStreamingSession,
  }; }),
}))

vi.mock('@/lib/sdk/streaming-session', () => ({
  StreamingSession: MockStreamingSession,
}))

// Mock sessionStore state
interface MockSessionState {
  activeSession: {
    id: string | null
    conversationId: string | null
    sdkSessionId: string | null
    messages: unknown[]
  } | null
}

// Global state for the mock (modified during tests)
declare global {
  // eslint-disable-next-line no-var
  var mockTieredTestSessionState: MockSessionState
}

globalThis.mockTieredTestSessionState = {
  activeSession: null,
}

// Mock useSessionStore with getState method
const mockUseSessionStore = Object.assign(
  vi.fn((selector?: (state: MockSessionState) => unknown) => {
    const state = globalThis.mockTieredTestSessionState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => globalThis.mockTieredTestSessionState,
  }
)

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: mockUseSessionStore,
}))

// Mock IPC
vi.mock('@/lib/ipc/conversation', () => ({
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: {
    getState: vi.fn().mockReturnValue({ accessMode: 'sandboxed', getAccessMode: () => 'sandboxed' }),
  },
}))


// =============================================================================
// Test Suite
// =============================================================================

describe('useStreamingMachineWrapper Tiered Storage (Phase 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    createdSessions.clear()
    mockTauriWindow()

    // Reset active session
    globalThis.mockTieredTestSessionState = {
      activeSession: null,
    }
  })

  afterEach(() => {
    cleanup()
    clearTauriWindow()
    vi.clearAllMocks()
  })

  // ===========================================================================
  // Session Switch Without Destroy (Task 2.6 Core Change)
  // ===========================================================================

  describe('session switch - LRU demotion (Phase 2)', () => {
    it('should NOT call destroyStreamingSession on session switch for idle session', async () => {
      // Import after mocks
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      // Setup: First session
      globalThis.mockTieredTestSessionState = {
        activeSession: { id: 'session_1', conversationId: 'conv_1', sdkSessionId: null, messages: [] },
      }

      const { rerender } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Verify first session created
      expect(mockGetOrCreateStreamingSession).toHaveBeenCalledWith('session_1', 'conv_1')

      // Reset mocks
      mockGetOrCreateStreamingSession.mockClear()
      mockDestroyStreamingSession.mockClear()

      // Switch to second session (old session is idle)
      globalThis.mockTieredTestSessionState = {
        activeSession: { id: 'session_2', conversationId: 'conv_2', sdkSessionId: null, messages: [] },
      }

      rerender()

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Verify second session created
      expect(mockGetOrCreateStreamingSession).toHaveBeenCalledWith('session_2', 'conv_2')

      // KEY ASSERTION: destroyStreamingSession should NOT be called
      // Phase 2 lets SessionManager's LRU handle demotion
      expect(mockDestroyStreamingSession).not.toHaveBeenCalled()
    })

    it('should keep session alive when it has active request (TIGER-9 preservation)', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      // Setup: First session with active request
      globalThis.mockTieredTestSessionState = {
        activeSession: { id: 'session_1', conversationId: 'conv_1', sdkSessionId: null, messages: [] },
      }

      const { rerender } = renderHook(() => useStreamingMachineWrapper())

      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Simulate active request on first session
      const session1 = createdSessions.get('session_1')
      if (session1) {
        session1.hasActiveRequest = vi.fn().mockReturnValue(true)
      }

      // Switch to second session
      globalThis.mockTieredTestSessionState = {
        activeSession: { id: 'session_2', conversationId: 'conv_2', sdkSessionId: null, messages: [] },
      }

      rerender()

      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // TIGER-9: Session with active request should NOT be destroyed
      expect(mockDestroyStreamingSession).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // SessionManager Delegation
  // ===========================================================================

  describe('SessionManager delegation', () => {
    it('should delegate to SessionManager.getOrCreateStreamingSession', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      globalThis.mockTieredTestSessionState = {
        activeSession: { id: 'test_session', conversationId: 'test_conv', sdkSessionId: null, messages: [] },
      }

      renderHook(() => useStreamingMachineWrapper())

      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      expect(mockGetOrCreateStreamingSession).toHaveBeenCalledWith('test_session', 'test_conv')
    })

    it('should trust SessionManager for tier transitions', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      // Create 5 sessions sequentially - SessionManager handles limits
      for (let i = 1; i <= 5; i++) {
        globalThis.mockTieredTestSessionState = {
          activeSession: { id: `session_${i}`, conversationId: `conv_${i}`, sdkSessionId: null, messages: [] },
        }

        const { unmount } = renderHook(() => useStreamingMachineWrapper())

        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 10))
        })

        unmount()
      }

      // All sessions should have been requested from SessionManager
      expect(mockGetOrCreateStreamingSession).toHaveBeenCalledTimes(5)

      // No explicit destroys - SessionManager handles LRU
      expect(mockDestroyStreamingSession).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // Background Streaming (TIGER-9)
  // ===========================================================================

  describe('background streaming (TIGER-9)', () => {
    it('should not cancel streaming when switching sessions', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      // Setup: First session streaming
      globalThis.mockTieredTestSessionState = {
        activeSession: { id: 'streaming_session', conversationId: 'conv_streaming', sdkSessionId: null, messages: [] },
      }

      const { rerender } = renderHook(() => useStreamingMachineWrapper())

      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Mark as streaming
      const streamingSession = createdSessions.get('streaming_session')
      if (streamingSession) {
        streamingSession.hasActiveRequest = vi.fn().mockReturnValue(true)
      }

      // Switch to new session
      globalThis.mockTieredTestSessionState = {
        activeSession: { id: 'new_session', conversationId: 'conv_new', sdkSessionId: null, messages: [] },
      }

      rerender()

      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Streaming session should NOT have cancel called
      expect(mockStreamingSessionCancel).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // No Hard-Coded Limits
  // ===========================================================================

  describe('no hard-coded limits', () => {
    it('should not enforce any session limit in the hook', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      // Create many sessions - hook should not block
      for (let i = 1; i <= 10; i++) {
        globalThis.mockTieredTestSessionState = {
          activeSession: { id: `session_${i}`, conversationId: `conv_${i}`, sdkSessionId: null, messages: [] },
        }

        const { unmount } = renderHook(() => useStreamingMachineWrapper())

        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 10))
        })

        unmount()
      }

      // All 10 sessions should have been created (SessionManager handles limits internally)
      expect(mockGetOrCreateStreamingSession).toHaveBeenCalledTimes(10)
    })
  })
})
