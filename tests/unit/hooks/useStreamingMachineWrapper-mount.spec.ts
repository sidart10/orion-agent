/**
 * useStreamingMachineWrapper Mount Behavior Tests
 *
 * TIGER-3: Verify that useStreamingMachineWrapper does NOT call
 * getOrCreateConversation('adhoc') on mount.
 *
 * TDD RED Phase - Tests written BEFORE implementation.
 * These tests MUST FAIL until the mount effect is removed from useStreamingMachineWrapper.
 *
 * Current behavior (BROKEN):
 * - useStreamingMachineWrapper.ts:183-200 has mount effect that calls:
 *   getOrCreateConversation('adhoc')
 * - This creates orphaned conversations with wrong IDs
 * - It bypasses the session management system
 *
 * Target behavior (FIX):
 * - Remove the mount effect (lines 183-200)
 * - Rely on activeSession.conversationId being set externally by useSessionLoader
 * - Do NOT auto-create conversations in the wrapper
 *
 * Test ID Convention: TIGER3-MOUNT-{SEQ}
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
  return vi.fn()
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

// Mock SessionManager
const mockGetOrCreateStreamingSession = vi.fn().mockImplementation(
  async (sessionId: string, conversationId: string) => {
    return new MockStreamingSession(sessionId, conversationId)
  }
)
const mockDestroyStreamingSession = vi.fn().mockResolvedValue(undefined)
// TIGER-9: Configurable mock for getStreamingSession (used to test background streaming)
const mockGetStreamingSession = vi.fn().mockReturnValue(undefined)

vi.mock('@/lib/sdk/session-manager', () => ({
  SessionManager: vi.fn().mockImplementation(function() { return {
    getOrCreateStreamingSession: mockGetOrCreateStreamingSession,
    destroyStreamingSession: mockDestroyStreamingSession,
    getStreamingSession: mockGetStreamingSession,
    getStreamingSessionCount: vi.fn().mockReturnValue(0),
  }; }),
  MAX_SESSIONS_PHASE1: 2,
}))

// Mock active session with conversationId already set (from useSessionLoader)
const mockActiveSession: {
  id: string
  sdkSessionId: string | undefined
  conversationId: string
  displayName: string
  type: 'daily' | 'adhoc'
  lastActive: string
  messageCount: number
  messages: Array<{ id: string; role: 'user' | 'assistant'; content: string; createdAt?: string; toolCalls?: string; toolResults?: string }>
} = {
  id: 'orion-daily-2026-01-29',
  sdkSessionId: 'sdk_loaded_from_db',
  conversationId: 'conv_from_session_loader', // CRITICAL: This should be used, NOT a new one
  displayName: 'Daily - January 29, 2026',
  type: 'daily' as const,
  lastActive: '2026-01-29T10:00:00Z',
  messageCount: 0,
  messages: [],
}

// Use globalThis for mutable state
declare global {
  // eslint-disable-next-line no-var
  var mockMountTestSessionState: {
    activeSession: typeof mockActiveSession | null
    activeSessionId: string | null
  }
}
globalThis.mockMountTestSessionState = {
  activeSession: null,
  activeSessionId: null,
}

// Mock session store
const mockUseSessionStore = Object.assign(
  vi.fn((selector?: (state: typeof globalThis.mockMountTestSessionState) => unknown) => {
    const state = globalThis.mockMountTestSessionState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => ({
      ...globalThis.mockMountTestSessionState,
      updateActiveSessionTitle: vi.fn(),
      setRecentSessions: vi.fn(),
    }),
  }
)

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: mockUseSessionStore,
}))

// Mock IPC modules
const mockChatSend = vi.fn().mockResolvedValue(undefined)
const mockChatCancel = vi.fn().mockResolvedValue(undefined)
const mockChatReady = vi.fn().mockResolvedValue(true)
const mockSubscribeToChatEvents = vi.fn().mockResolvedValue(() => {})
const mockGetEventBuffer = vi.fn().mockReturnValue({ setCurrentRequest: vi.fn() })
const mockResetEventBuffer = vi.fn()
const mockSendMessage = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/ipc/chat', () => ({
  chatSend: (...args: unknown[]) => mockChatSend(...args),
  chatCancel: (...args: unknown[]) => mockChatCancel(...args),
  chatReady: () => mockChatReady(),
  subscribeToChatEvents: (...args: unknown[]) => mockSubscribeToChatEvents(...args),
  getEventBuffer: (...args: unknown[]) => mockGetEventBuffer(...args),
  resetEventBuffer: () => mockResetEventBuffer(),
  sendMessage: (...args: unknown[]) => mockSendMessage(...args),
  getConversationHandlers: () => new Map(),
  getSessionHandlers: () => new Map(),
  getSubscriptionRefCount: () => 0,
}))

// CRITICAL: Track calls to getOrCreateConversation
const mockGetOrCreateConversation = vi.fn().mockResolvedValue('conv_should_not_be_called')
const mockSaveConversationTurn = vi.fn().mockResolvedValue(undefined)
const mockUpdateSdkSessionId = vi.fn().mockResolvedValue(undefined)
const mockUpdateConversationTitle = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/ipc/conversation', () => ({
  getOrCreateConversation: (...args: unknown[]) => mockGetOrCreateConversation(...args),
  saveConversationTurn: (...args: unknown[]) => mockSaveConversationTurn(...args),
  updateSdkSessionId: (...args: unknown[]) => mockUpdateSdkSessionId(...args),
  updateConversationTitle: (...args: unknown[]) => mockUpdateConversationTitle(...args),
  formatTimestamp: (ts: number) => new Date(ts).toISOString(),
}))

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: {
    getState: vi.fn().mockReturnValue({ accessMode: 'sandboxed', getAccessMode: () => 'sandboxed' }),
  },
}))


// =============================================================================
// Test Suite
// =============================================================================

describe('useStreamingMachineWrapper Mount Effect Removal (TIGER-3)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mockTauriWindow()
    globalThis.mockMountTestSessionState = {
      activeSession: mockActiveSession,
      activeSessionId: mockActiveSession.id,
    }
    // Reset the singleton SessionManager between tests
    const { _resetSessionManagerForTesting } = await import('@/hooks/useStreamingMachineWrapper')
    _resetSessionManagerForTesting()
  })

  afterEach(() => {
    clearTauriWindow()
    cleanup()
  })

  // TIGER3-MOUNT-001: Should NOT call getOrCreateConversation on mount
  it('TIGER3-MOUNT-001: does NOT call getOrCreateConversation on mount', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // Ensure conversationId is already set in activeSession
    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        conversationId: 'conv_already_set_by_loader',
      },
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    // Wait for all effects to run
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // CRITICAL ASSERTION: getOrCreateConversation should NOT be called
    // The mount effect at lines 183-200 should be REMOVED
    // Instead, the wrapper should use activeSession.conversationId
    expect(mockGetOrCreateConversation).not.toHaveBeenCalled()
  })

  // TIGER3-MOUNT-002: Should use activeSession.conversationId directly
  it('TIGER3-MOUNT-002: uses conversationId from activeSession (not creating new)', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    const expectedConversationId = 'conv_from_active_session_xyz'
    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        conversationId: expectedConversationId,
      },
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // Should pass the activeSession.conversationId to SessionManager
    expect(mockGetOrCreateStreamingSession).toHaveBeenCalledWith(
      mockActiveSession.id,
      expectedConversationId
    )

    // And NOT call getOrCreateConversation
    expect(mockGetOrCreateConversation).not.toHaveBeenCalled()
  })

  // TIGER3-MOUNT-003: Should not create conversation when activeSession is null
  it('TIGER3-MOUNT-003: does NOT create conversation when activeSession is null', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // No active session (app just loaded, useSessionLoader hasn't set one yet)
    globalThis.mockMountTestSessionState = {
      activeSession: null,
      activeSessionId: null,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // Should NOT call getOrCreateConversation - wait for useSessionLoader to set activeSession
    expect(mockGetOrCreateConversation).not.toHaveBeenCalled()

    // Should NOT call SessionManager either - no session to create streaming for
    expect(mockGetOrCreateStreamingSession).not.toHaveBeenCalled()
  })

  // TIGER3-MOUNT-004: Multiple mounts should not create multiple conversations
  it('TIGER3-MOUNT-004: multiple rapid mounts do NOT create multiple conversations', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        conversationId: 'conv_single_instance',
      },
      activeSessionId: mockActiveSession.id,
    }

    // Mount/unmount rapidly (simulating React StrictMode)
    for (let i = 0; i < 5; i++) {
      const { unmount } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      unmount()
    }

    // getOrCreateConversation should NEVER be called
    expect(mockGetOrCreateConversation).not.toHaveBeenCalled()
  })

  // TIGER3-MOUNT-005: The removed effect should not cause orphan conversations
  it('TIGER3-MOUNT-005: no orphan conversations created on mount', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // Track all conversation IDs used
    const conversationIdsUsed: string[] = []
    mockGetOrCreateStreamingSession.mockImplementation(
      async (sessionId: string, conversationId: string) => {
        conversationIdsUsed.push(conversationId)
        return new MockStreamingSession(sessionId, conversationId)
      }
    )

    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        conversationId: 'conv_no_orphans',
      },
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // Only the activeSession.conversationId should be used
    expect(conversationIdsUsed).toEqual(['conv_no_orphans'])

    // No calls to create new conversations
    expect(mockGetOrCreateConversation).not.toHaveBeenCalled()
  })

  // TIGER3-MOUNT-006: Session without conversationId should wait, not create
  it('TIGER3-MOUNT-006: waits for conversationId instead of creating new (edge case)', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // Session exists but without conversationId (shouldn't happen in practice, but testing edge case)
    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        conversationId: undefined as unknown as string, // Missing conversationId
      },
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // Even in this edge case, should NOT call getOrCreateConversation with 'adhoc'
    // The old behavior was: getOrCreateConversation('adhoc') on mount
    // New behavior: wait for proper conversationId or handle gracefully
    expect(mockGetOrCreateConversation).not.toHaveBeenCalledWith('adhoc')
  })

  // TIGER3-MOUNT-007: Verify the specific problematic call pattern is gone
  it('TIGER3-MOUNT-007: the specific adhoc creation pattern is removed', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // This test specifically targets the removed code:
    // useEffect(() => {
    //   if (isTauri() && !conversationIdRef.current && !conversationIdPromiseRef.current) {
    //     conversationIdPromiseRef.current = getOrCreateConversation('adhoc')
    //       .then((id) => { ... })
    //   }
    // }, [])
    //
    // The key issue: calling getOrCreateConversation('adhoc') without checking activeSession

    globalThis.mockMountTestSessionState = {
      activeSession: mockActiveSession,
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    // The SPECIFIC call pattern that was problematic
    expect(mockGetOrCreateConversation).not.toHaveBeenCalledWith('adhoc')
    expect(mockGetOrCreateConversation).not.toHaveBeenCalledWith('adhoc', undefined, undefined)
  })

  // TIGER3-MOUNT-008: With activeSession.conversationId, streaming works correctly
  it('TIGER3-MOUNT-008: streaming session uses correct conversationId from activeSession', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    const correctConversationId = 'conv_correct_from_loader'
    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        conversationId: correctConversationId,
      },
      activeSessionId: mockActiveSession.id,
    }

    const { result } = renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // Send a message
    await act(async () => {
      await result.current.send('Hello')
    })

    // The StreamingSession should have been created with the CORRECT conversationId
    expect(mockGetOrCreateStreamingSession).toHaveBeenCalledWith(
      mockActiveSession.id,
      correctConversationId
    )

    // NOT with some auto-generated adhoc conversation
    expect(mockGetOrCreateConversation).not.toHaveBeenCalled()
  })
})

// =============================================================================
// Additional Edge Case Tests
// =============================================================================

describe('useStreamingMachineWrapper Mount Edge Cases (TIGER-3)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mockTauriWindow()
    globalThis.mockMountTestSessionState = {
      activeSession: mockActiveSession,
      activeSessionId: mockActiveSession.id,
    }
    const { _resetSessionManagerForTesting } = await import('@/hooks/useStreamingMachineWrapper')
    _resetSessionManagerForTesting()
  })

  afterEach(() => {
    clearTauriWindow()
    cleanup()
  })

  // TIGER3-MOUNT-009: Non-Tauri environment should not create conversations
  it('TIGER3-MOUNT-009: non-Tauri environment does not call getOrCreateConversation', async () => {
    // Remove Tauri from window
    clearTauriWindow()

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    globalThis.mockMountTestSessionState = {
      activeSession: mockActiveSession,
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    expect(mockGetOrCreateConversation).not.toHaveBeenCalled()
  })

  // TIGER3-MOUNT-010: Switching sessions should not trigger orphan creation
  it('TIGER3-MOUNT-010: session switch uses new activeSession.conversationId', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // Start with session A
    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        id: 'session-a',
        conversationId: 'conv_session_a',
      },
      activeSessionId: 'session-a',
    }

    const { rerender } = renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    // Switch to session B
    mockGetOrCreateStreamingSession.mockClear()

    await act(async () => {
      globalThis.mockMountTestSessionState = {
        activeSession: {
          ...mockActiveSession,
          id: 'session-b',
          conversationId: 'conv_session_b',
        },
        activeSessionId: 'session-b',
      }
    })

    rerender()

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    // Should use conversation from session B, not create new
    expect(mockGetOrCreateStreamingSession).toHaveBeenCalledWith(
      'session-b',
      'conv_session_b'
    )

    // Never call getOrCreateConversation
    expect(mockGetOrCreateConversation).not.toHaveBeenCalled()
  })
})

// =============================================================================
// TIGER-8: Tool Deserialization Tests
// =============================================================================

describe('useStreamingMachineWrapper Tool Deserialization (TIGER-8)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mockTauriWindow()
    const { _resetSessionManagerForTesting } = await import('@/hooks/useStreamingMachineWrapper')
    _resetSessionManagerForTesting()
  })

  afterEach(() => {
    clearTauriWindow()
    cleanup()
  })

  // TIGER8-TOOL-001: Tools should be deserialized when loading messages
  it('TIGER8-TOOL-001: deserializes toolCalls and toolResults JSON when loading messages', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // Session with messages that have tool data stored as JSON strings
    const toolCallsJson = JSON.stringify([
      { id: 'tool_1', name: 'Read', input: { file: 'test.ts' } },
      { id: 'tool_2', name: 'Grep', input: { pattern: 'foo' } },
    ])
    const toolResultsJson = JSON.stringify([
      { toolId: 'tool_1', result: 'file contents here', isError: false },
      { toolId: 'tool_2', result: 'grep results', isError: false },
    ])

    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        messages: [
          {
            id: 'msg_1',
            role: 'user' as const,
            content: 'Hello',
            createdAt: '2026-01-29T10:00:00Z',
          },
          {
            id: 'msg_2',
            role: 'assistant' as const,
            content: 'I will read the file',
            createdAt: '2026-01-29T10:00:01Z',
            toolCalls: toolCallsJson,
            toolResults: toolResultsJson,
          },
        ],
      },
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // loadMessages should have been called with properly deserialized tools
    expect(mockStreamingSessionLoadMessages).toHaveBeenCalled()
    const loadedMessages = mockStreamingSessionLoadMessages.mock.calls[0][0]

    // First message (user) has no tools
    expect(loadedMessages[0].toolUses).toBeUndefined()

    // Second message (assistant) should have deserialized toolUses
    expect(loadedMessages[1].toolUses).toBeDefined()
    expect(loadedMessages[1].toolUses).toHaveLength(2)
    expect(loadedMessages[1].toolUses[0]).toEqual({
      id: 'tool_1',
      name: 'Read',
      status: 'complete',
      input: { file: 'test.ts' },
      result: 'file contents here',
      isError: false,
    })
    expect(loadedMessages[1].toolUses[1]).toEqual({
      id: 'tool_2',
      name: 'Grep',
      status: 'complete',
      input: { pattern: 'foo' },
      result: 'grep results',
      isError: false,
    })
  })

  // TIGER8-TOOL-002: Error tools should have 'error' status
  it('TIGER8-TOOL-002: deserializes error tools with correct status', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    const toolCallsJson = JSON.stringify([
      { id: 'tool_err', name: 'Bash', input: { command: 'bad_cmd' } },
    ])
    const toolResultsJson = JSON.stringify([
      { toolId: 'tool_err', result: 'Command not found', isError: true },
    ])

    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        messages: [
          {
            id: 'msg_err',
            role: 'assistant' as const,
            content: 'Running command',
            createdAt: '2026-01-29T10:00:00Z',
            toolCalls: toolCallsJson,
            toolResults: toolResultsJson,
          },
        ],
      },
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    expect(mockStreamingSessionLoadMessages).toHaveBeenCalled()
    const loadedMessages = mockStreamingSessionLoadMessages.mock.calls[0][0]

    expect(loadedMessages[0].toolUses[0]).toEqual({
      id: 'tool_err',
      name: 'Bash',
      status: 'error', // Should be 'error' when isError is true
      input: { command: 'bad_cmd' },
      result: 'Command not found',
      isError: true,
    })
  })

  // TIGER8-TOOL-003: Gracefully handle malformed JSON
  it('TIGER8-TOOL-003: handles malformed JSON gracefully', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // Suppress the expected warning
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        messages: [
          {
            id: 'msg_bad',
            role: 'assistant' as const,
            content: 'Some text',
            createdAt: '2026-01-29T10:00:00Z',
            toolCalls: 'not valid json {{{',
            toolResults: 'also invalid',
          },
        ],
      },
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    expect(mockStreamingSessionLoadMessages).toHaveBeenCalled()
    const loadedMessages = mockStreamingSessionLoadMessages.mock.calls[0][0]

    // Should still load the message, just without tools
    expect(loadedMessages[0].id).toBe('msg_bad')
    expect(loadedMessages[0].content).toBe('Some text')
    expect(loadedMessages[0].toolUses).toBeUndefined()

    // Should have logged a warning
    expect(warnSpy).toHaveBeenCalledWith(
      '[WARN] [useStreamingSession] Failed to parse tool data:',
      expect.any(Error)
    )

    warnSpy.mockRestore()
  })

  // TIGER8-TOOL-004: Handle missing toolResults
  it('TIGER8-TOOL-004: handles missing toolResults gracefully', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    const toolCallsJson = JSON.stringify([
      { id: 'tool_no_result', name: 'Read', input: { file: 'test.ts' } },
    ])
    // No toolResults - could happen with interrupted sessions

    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        messages: [
          {
            id: 'msg_partial',
            role: 'assistant' as const,
            content: 'Reading file',
            createdAt: '2026-01-29T10:00:00Z',
            toolCalls: toolCallsJson,
            // toolResults intentionally missing
          },
        ],
      },
      activeSessionId: mockActiveSession.id,
    }

    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    expect(mockStreamingSessionLoadMessages).toHaveBeenCalled()
    const loadedMessages = mockStreamingSessionLoadMessages.mock.calls[0][0]

    // Should still create toolUses, just without results
    expect(loadedMessages[0].toolUses).toHaveLength(1)
    expect(loadedMessages[0].toolUses[0]).toEqual({
      id: 'tool_no_result',
      name: 'Read',
      status: 'complete', // Default to complete even without result
      input: { file: 'test.ts' },
      result: undefined,
      isError: undefined,
    })
  })
})

// =============================================================================
// TIGER-9: Background Streaming Tests
// =============================================================================

describe('useStreamingMachineWrapper Background Streaming (TIGER-9)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mockTauriWindow()
    const { _resetSessionManagerForTesting } = await import('@/hooks/useStreamingMachineWrapper')
    _resetSessionManagerForTesting()
  })

  afterEach(() => {
    clearTauriWindow()
    cleanup()
  })

  // TIGER9-BG-001: Sessions with active requests should NOT be destroyed on switch
  it('TIGER9-BG-001: does NOT destroy session with active request on switch', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // Create a mock session that has an active request
    const activeSessionMock = new MockStreamingSession('session-a', 'conv_session_a')

    // Configure getStreamingSession to return our session when called with 'session-a'
    mockGetStreamingSession.mockImplementation((sessionId: string) => {
      if (sessionId === 'session-a') return activeSessionMock
      return undefined
    })

    // Session A is streaming (has active request)
    mockStreamingSessionHasActiveRequest.mockReturnValue(true)

    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        id: 'session-a',
        conversationId: 'conv_session_a',
      },
      activeSessionId: 'session-a',
    }

    const { rerender } = renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    // Clear mocks to track switch behavior
    mockDestroyStreamingSession.mockClear()
    mockStreamingSessionCancel.mockClear()

    // Switch to session B
    await act(async () => {
      globalThis.mockMountTestSessionState = {
        activeSession: {
          ...mockActiveSession,
          id: 'session-b',
          conversationId: 'conv_session_b',
        },
        activeSessionId: 'session-b',
      }
    })

    rerender()

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // CRITICAL: Session A should NOT be cancelled or destroyed
    expect(mockStreamingSessionCancel).not.toHaveBeenCalled()
    expect(mockDestroyStreamingSession).not.toHaveBeenCalled()
  })

  // TIGER9-BG-002: Phase 2 - Idle sessions are NOT destroyed on switch (LRU handles demotion)
  // Updated from Phase 1 behavior where idle sessions were explicitly destroyed.
  // Phase 2 lets SessionManager's tiered storage handle demotion via LRU when limit is reached.
  it('TIGER9-BG-002: does NOT destroy idle session on switch (Phase 2 LRU)', async () => {
    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // Create a mock session that is idle (no active request)
    const idleSessionMock = new MockStreamingSession('session-a', 'conv_session_a')

    // Configure getStreamingSession to return our session when called with 'session-a'
    mockGetStreamingSession.mockImplementation((sessionId: string) => {
      if (sessionId === 'session-a') return idleSessionMock
      return undefined
    })

    // Session A is idle (no active request)
    mockStreamingSessionHasActiveRequest.mockReturnValue(false)

    globalThis.mockMountTestSessionState = {
      activeSession: {
        ...mockActiveSession,
        id: 'session-a',
        conversationId: 'conv_session_a',
      },
      activeSessionId: 'session-a',
    }

    const { rerender } = renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    // Clear mocks to track switch behavior
    mockDestroyStreamingSession.mockClear()

    // Switch to session B
    await act(async () => {
      globalThis.mockMountTestSessionState = {
        activeSession: {
          ...mockActiveSession,
          id: 'session-b',
          conversationId: 'conv_session_b',
        },
        activeSessionId: 'session-b',
      }
    })

    rerender()

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // Phase 2: Session A should NOT be destroyed - LRU handles demotion when limit is reached
    // The session stays in hot tier until SessionManager needs to make room
    expect(mockDestroyStreamingSession).not.toHaveBeenCalled()
  })
})
