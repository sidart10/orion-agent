/**
 * Session Title Generation Tests
 * Bug: TIGER-TITLE-DESYNC
 *
 * Verifies that title generation updates BOTH:
 * 1. The Zustand store (for header UI) - immediate/optimistic
 * 2. The database (for persistence) - async
 *
 * Root Cause: The wrapper was saving to DB and refreshing sidebar,
 * but never updating the Zustand store for the header.
 *
 * Fix: Added useSessionStore.getState().updateActiveSessionTitle()
 * BEFORE the DB update for optimistic header updates.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'

// =============================================================================
// Mocks (following patterns from useStreamingMachine-wrapper.spec.ts)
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

// Track mock calls for verification
const mockUpdateActiveSessionTitle = vi.fn()
const mockSetRecentSessions = vi.fn()

// Mock active session
const mockActiveSession = {
  id: 'orion-daily-2026-01-30',
  sdkSessionId: 'sdk_loaded_from_db',
  conversationId: 'conv_test-123',
  displayName: 'Daily - January 30, 2026',
  type: 'daily' as const,
  lastActive: '2026-01-30T10:00:00Z',
  messageCount: 0,
  messages: [],
}

// Use globalThis for mutable state
declare global {
  // eslint-disable-next-line no-var
  var mockTitleTestState: {
    activeSession: typeof mockActiveSession | null
    activeSessionId: string | null
    recentSessions: unknown[]
  }
}
globalThis.mockTitleTestState = {
  activeSession: null,
  activeSessionId: null,
  recentSessions: [],
}

// Mock useSessionStore with getState() for imperative access
const mockUseSessionStore = Object.assign(
  vi.fn((selector?: (state: typeof globalThis.mockTitleTestState) => unknown) => {
    const state = globalThis.mockTitleTestState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => ({
      ...globalThis.mockTitleTestState,
      updateActiveSessionTitle: mockUpdateActiveSessionTitle,
      setRecentSessions: mockSetRecentSessions,
    }),
  }
)

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: mockUseSessionStore,
}))

// Mock IPC calls
const mockUpdateConversationTitle = vi.fn().mockResolvedValue(undefined)
const mockUpdateSdkSessionId = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/ipc/conversation', () => ({
  updateConversationTitle: (...args: unknown[]) => mockUpdateConversationTitle(...args),
  updateSdkSessionId: (...args: unknown[]) => mockUpdateSdkSessionId(...args),
  formatTimestamp: (ts: number) => new Date(ts).toISOString(),
}))

// Mock Tauri invoke
const mockInvoke = vi.fn().mockResolvedValue([])
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

// Mock title generator
vi.mock('@/lib/sdk/title-generator', () => ({
  extractTitle: (prompt: string) => {
    // Simulate the real extractTitle behavior - returns first sentence
    const firstSentence = prompt.split(/[.!?]/)[0]?.trim()
    return firstSentence || 'New conversation'
  },
}))

// Track subscription state
let mockSnapshotValue = 'idle'
let mockSnapshotMessages: unknown[] = []
let mockSnapshotCallback: ((state: unknown) => void) | null = null

// Helper to create a snapshot
const createSnapshot = (value: string, messages: unknown[] = []) => ({
  value,
  context: {
    messages,
    error: null,
    toolUses: [],
    session: null,
    currentThinking: '',
    retryAttempt: 0,
    pendingUserMessage: null,
    sdkSessionId: null,
  },
})

// Mock StreamingSession
class MockStreamingSession {
  sessionId: string
  conversationId: string

  constructor(sessionId: string, conversationId: string) {
    this.sessionId = sessionId
    this.conversationId = conversationId
  }

  send = vi.fn().mockResolvedValue('req_mock_123')

  getSnapshot = vi.fn(() => createSnapshot(mockSnapshotValue, mockSnapshotMessages))

  subscribe = vi.fn((callback: (state: unknown) => void) => {
    mockSnapshotCallback = callback
    callback(this.getSnapshot())
    return vi.fn() // unsubscribe
  })

  destroy = vi.fn()
  hasActiveRequest = vi.fn().mockReturnValue(false)
  getCurrentRequestId = vi.fn().mockReturnValue(null)
  cancel = vi.fn().mockResolvedValue(undefined)
  retry = vi.fn()
  reset = vi.fn()
  loadMessages = vi.fn()
  setRuntimeSessionId = vi.fn()
  getRuntimeSessionId = vi.fn().mockReturnValue(null)
  resetSdkSession = vi.fn()
  setAccessMode = vi.fn()
  setModel = vi.fn()
  setEffort = vi.fn()
  setAgentSlug = vi.fn()
  setProjectPath = vi.fn()
  restoreActivityStream = vi.fn()
  restoreContextTokens = vi.fn()
  getActorSnapshot = vi.fn(() => createSnapshot(mockSnapshotValue, mockSnapshotMessages))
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
  MAX_SESSIONS_PHASE1: 2,
}))

// Mock IPC chat module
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

// =============================================================================
// Tests
// =============================================================================

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: {
    getState: vi.fn().mockReturnValue({ accessMode: 'sandboxed', getAccessMode: () => 'sandboxed' }),
  },
}))


describe('Session Title Generation (TIGER-TITLE-DESYNC)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    mockTauriWindow()
    mockSnapshotValue = 'idle'
    mockSnapshotMessages = []
    mockSnapshotCallback = null

    // Reset state
    globalThis.mockTitleTestState = {
      activeSession: mockActiveSession,
      activeSessionId: mockActiveSession.id,
      recentSessions: [],
    }

    // Reset the singleton SessionManager between tests
    const { _resetSessionManagerForTesting } = await import('@/hooks/useStreamingMachineWrapper')
    _resetSessionManagerForTesting()
  })

  afterEach(() => {
    cleanup()
    clearTauriWindow()
    vi.useRealTimers()
  })

  it('TITLE-001: calls updateActiveSessionTitle when state transitions to complete with pending title', async () => {
    // This test verifies the TIGER-TITLE-DESYNC fix is in place.
    // Title generation uses a 6-second heuristic fallback timeout
    // (waits for AI title event first). We use fake timers to advance past it.
    const { useStreamingMachineWrapper } = await import(
      '@/hooks/useStreamingMachineWrapper'
    )

    const { result } = renderHook(() =>
      useStreamingMachineWrapper()
    )

    // Wait for initialization
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    // Simulate sending first message (this sets pendingTitleGeneration)
    await act(async () => {
      await result.current.send('Help me write a blog post about React hooks')
    })

    // Now simulate state transitioning to 'complete'
    await act(async () => {
      mockSnapshotValue = 'complete'
      mockSnapshotMessages = [{ role: 'user', content: 'Help me write a blog post about React hooks' }]
      if (mockSnapshotCallback) {
        mockSnapshotCallback(createSnapshot('complete', mockSnapshotMessages))
      }
    })

    // Advance past the 6-second heuristic fallback timeout
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6100)
    })

    // Verify the fix: updateActiveSessionTitle should be called
    expect(mockUpdateActiveSessionTitle).toHaveBeenCalledWith(
      'conv_test-123',
      'Help me write a blog post about React hooks'
    )

    // Also verify DB update was called (existing behavior)
    expect(mockUpdateConversationTitle).toHaveBeenCalledWith(
      'conv_test-123',
      'Help me write a blog post about React hooks'
    )
  }, 15000)

  it('TITLE-002: updateActiveSessionTitle called BEFORE updateConversationTitle (optimistic update)', async () => {
    // This verifies the ordering: store first (sync), then DB (async).
    // The heuristic fallback fires after 6 seconds, calling store then DB.
    const callOrder: string[] = []

    // Track call order
    mockUpdateActiveSessionTitle.mockImplementation(() => {
      callOrder.push('store')
    })
    mockUpdateConversationTitle.mockImplementation(() => {
      callOrder.push('db')
      return Promise.resolve()
    })

    const { useStreamingMachineWrapper } = await import(
      '@/hooks/useStreamingMachineWrapper'
    )

    const { result } = renderHook(() =>
      useStreamingMachineWrapper()
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    await act(async () => {
      await result.current.send('Test message for ordering')
    })

    await act(async () => {
      mockSnapshotValue = 'complete'
      mockSnapshotMessages = [{ role: 'user', content: 'Test message for ordering' }]
      if (mockSnapshotCallback) {
        mockSnapshotCallback(createSnapshot('complete', mockSnapshotMessages))
      }
    })

    // Advance past the 6-second heuristic fallback timeout
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6100)
    })

    // Verify store update happens BEFORE DB update in each pair.
    // Two pairs expected: immediate title on send() + heuristic fallback after 6s.
    expect(callOrder.length).toBeGreaterThanOrEqual(2)
    // Each pair is ['store', 'db'] — store always before db
    expect(callOrder[0]).toBe('store')
    expect(callOrder[1]).toBe('db')
  }, 15000)

  it('TITLE-003: does not update title on subsequent messages', async () => {
    // Title should only be generated on the FIRST message
    const { useStreamingMachineWrapper } = await import(
      '@/hooks/useStreamingMachineWrapper'
    )

    // Start with a session that already has messages
    mockSnapshotMessages = [
      { role: 'user', content: 'Previous message' },
      { role: 'assistant', content: 'Previous response' },
    ]

    const { result } = renderHook(() =>
      useStreamingMachineWrapper()
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    // Send another message (not the first)
    await act(async () => {
      await result.current.send('Another message')
    })

    // Simulate complete
    await act(async () => {
      mockSnapshotValue = 'complete'
      mockSnapshotMessages = [
        { role: 'user', content: 'Previous message' },
        { role: 'assistant', content: 'Previous response' },
        { role: 'user', content: 'Another message' },
      ]
      if (mockSnapshotCallback) {
        mockSnapshotCallback(createSnapshot('complete', mockSnapshotMessages))
      }
    })

    // Advance past the 6-second timeout to confirm nothing fires
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6100)
    })

    // Title update should NOT be called for subsequent messages
    expect(mockUpdateActiveSessionTitle).not.toHaveBeenCalled()
    expect(mockUpdateConversationTitle).not.toHaveBeenCalled()
  }, 15000)

  it('TITLE-004: does not update title when extracted title equals "New conversation"', async () => {
    // Edge case: if extractTitle returns the fallback, don't update
    const { useStreamingMachineWrapper } = await import(
      '@/hooks/useStreamingMachineWrapper'
    )

    const { result } = renderHook(() =>
      useStreamingMachineWrapper()
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    // Send an empty-ish message that would result in fallback title
    await act(async () => {
      await result.current.send('')
    })

    await act(async () => {
      mockSnapshotValue = 'complete'
      mockSnapshotMessages = [{ role: 'user', content: '' }]
      if (mockSnapshotCallback) {
        mockSnapshotCallback(createSnapshot('complete', mockSnapshotMessages))
      }
    })

    // Advance past the 6-second timeout to confirm nothing fires
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6100)
    })

    // Should NOT update with fallback title
    expect(mockUpdateActiveSessionTitle).not.toHaveBeenCalled()
  }, 15000)
})
