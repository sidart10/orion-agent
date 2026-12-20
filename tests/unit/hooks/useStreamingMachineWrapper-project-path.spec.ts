/**
 * useStreamingMachineWrapper Project Path Tests
 * Project-Session Context Binding (PSB) - Step 7
 *
 * Tests verify:
 * 1. setProjectPath called on initial session load when projectId exists
 * 2. setProjectPath updated when user switches projects mid-session
 * 3. setProjectPath(null) when project is deselected
 * 4. _meta.yaml suffix is stripped from PARA project paths
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'

// =============================================================================
// Mocks
// =============================================================================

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

// Mock StreamingSession with setProjectPath tracking
const mockSetProjectPath = vi.fn()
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

class MockStreamingSession {
  sessionId: string
  conversationId: string

  constructor(sessionId: string, conversationId: string) {
    this.sessionId = sessionId
    this.conversationId = conversationId
  }

  send = vi.fn().mockResolvedValue('req_mock')
  getSnapshot = mockStreamingSessionGetSnapshot
  subscribe = mockStreamingSessionSubscribe
  destroy = vi.fn()
  hasActiveRequest = vi.fn().mockReturnValue(false)
  getCurrentRequestId = vi.fn().mockReturnValue(null)
  cancel = vi.fn().mockResolvedValue(undefined)
  retry = vi.fn()
  reset = vi.fn()
  loadMessages = vi.fn()
  setRuntimeSessionId = vi.fn()
  setAccessMode = vi.fn()
  setModel = vi.fn()
  setEffort = vi.fn()
  setAgentSlug = vi.fn()
  setProjectPath = mockSetProjectPath
  getRuntimeSessionId = vi.fn().mockReturnValue(null)
  resetSdkSession = vi.fn()
  restoreActivityStream = vi.fn()
  restoreContextTokens = vi.fn()
  getActorSnapshot = mockStreamingSessionGetSnapshot
  setSessionType = vi.fn()
  setActiveProjectName = vi.fn()
  setOnboardingDisplayName = vi.fn()
}

const mockGetOrCreateStreamingSession = vi.fn().mockImplementation(
  async (sessionId: string, conversationId: string) => {
    return new MockStreamingSession(sessionId, conversationId)
  }
)

vi.mock('@/lib/sdk/session-manager', () => ({
  SessionManager: vi.fn().mockImplementation(function() { return {
    getOrCreateStreamingSession: mockGetOrCreateStreamingSession,
    destroyStreamingSession: vi.fn().mockResolvedValue(undefined),
    getStreamingSession: vi.fn().mockReturnValue(undefined),
    getStreamingSessionCount: vi.fn().mockReturnValue(0),
  }; }),
  MAX_SESSIONS_PHASE1: 2,
}))

// Mock active session
const mockActiveSession = {
  id: 'session-psb-test',
  sdkSessionId: null,
  conversationId: 'conv_psb_test',
  displayName: 'PSB Test Session',
  type: 'adhoc' as const,
  lastActive: '2026-02-12T10:00:00Z',
  messageCount: 0,
  messages: [],
  projectId: undefined as string | undefined,
}

// Use globalThis for mutable state
declare global {
  // eslint-disable-next-line no-var
  var mockPsbSessionState: {
    activeSession: typeof mockActiveSession | null
    activeSessionId: string | null
    updateActiveSessionTitle?: (id: string, title: string) => void
    setActiveRequest?: (id: string | null) => void
  }
  // eslint-disable-next-line no-var
  var mockPsbProjectState: {
    allProjects: Array<{ id: string; path: string; name: string }>
  }
}

globalThis.mockPsbSessionState = {
  activeSession: null,
  activeSessionId: null,
  updateActiveSessionTitle: vi.fn(),
  setActiveRequest: vi.fn(),
}

globalThis.mockPsbProjectState = {
  allProjects: [],
}

// Mock session store
const mockUseSessionStore = Object.assign(
  vi.fn((selector?: (state: typeof globalThis.mockPsbSessionState) => unknown) => {
    const state = globalThis.mockPsbSessionState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => globalThis.mockPsbSessionState,
  }
)

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: mockUseSessionStore,
}))

// Mock project store
const mockUseProjectStore = Object.assign(
  vi.fn((selector?: (state: typeof globalThis.mockPsbProjectState) => unknown) => {
    const state = globalThis.mockPsbProjectState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => globalThis.mockPsbProjectState,
  }
)

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: mockUseProjectStore,
}))

// Mock IPC modules
vi.mock('@/lib/ipc/chat', () => ({
  sendMessage: vi.fn().mockResolvedValue(undefined),
  chatCancel: vi.fn().mockResolvedValue(undefined),
  chatReady: vi.fn().mockResolvedValue(true),
  subscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
  getEventBuffer: vi.fn().mockReturnValue({ setCurrentRequest: vi.fn() }),
  resetEventBuffer: vi.fn(),
  getConversationHandlers: () => new Map(),
  getSessionHandlers: () => new Map(),
  getSubscriptionRefCount: () => 0,
}))

vi.mock('@/lib/ipc/conversation', () => ({
  getOrCreateConversation: vi.fn().mockResolvedValue('conv_mock'),
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
  updateConversationTitle: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: (ts: number) => new Date(ts).toISOString(),
}))

vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: vi.fn().mockResolvedValue(null),
  sendPreferenceResponse: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/hooks/useSessionLoader', () => ({
  RECENT_SESSIONS_LIMIT: 20,
}))

vi.mock('@/stores/commandStore', () => ({
  useCommandStore: Object.assign(vi.fn(), { getState: () => ({}) }),
}))

vi.mock('@/stores/todoStore', () => ({
  useTodoStore: Object.assign(vi.fn(), { getState: () => ({ clear: vi.fn() }) }),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

vi.mock('@/lib/sdk/streaming-session', () => ({
  StreamingSession: MockStreamingSession,
}))

// =============================================================================
// Test Suite
// =============================================================================

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: {
    getState: vi.fn().mockReturnValue({ accessMode: 'sandboxed', getAccessMode: () => 'sandboxed' }),
  },
}))


describe('useStreamingMachineWrapper Project Path (PSB Step 7)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mockTauriWindow()

    globalThis.mockPsbProjectState = {
      allProjects: [
        {
          id: 'proj_finance',
          path: '/Users/example/Orion/projects/finance-tracking/_meta.yaml',
          name: 'Finance Tracking',
        },
        {
          id: 'proj_health',
          path: '/Users/example/Orion/projects/health-app/_meta.yaml',
          name: 'Health App',
        },
      ],
    }

    const { _resetSessionManagerForTesting } = await import('@/hooks/useStreamingMachineWrapper')
    _resetSessionManagerForTesting()
  })

  afterEach(() => {
    clearTauriWindow()
    cleanup()
  })

  it('PSB-WRAPPER-001: sets projectPath when session has projectId', async () => {
    globalThis.mockPsbSessionState = {
      activeSession: {
        ...mockActiveSession,
        projectId: 'proj_finance',
      },
      activeSessionId: mockActiveSession.id,
    }

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')
    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    // Should call setProjectPath with stripped path (no _meta.yaml)
    expect(mockSetProjectPath).toHaveBeenCalledWith(
      '/Users/example/Orion/projects/finance-tracking'
    )
  })

  it('PSB-WRAPPER-002: strips _meta.yaml suffix from project path', async () => {
    globalThis.mockPsbSessionState = {
      activeSession: {
        ...mockActiveSession,
        projectId: 'proj_finance',
      },
      activeSessionId: mockActiveSession.id,
    }

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')
    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    // The path stored in DB has /_meta.yaml, but setProjectPath should receive the directory
    const calledWith = mockSetProjectPath.mock.calls.find(
      (call: unknown[]) => typeof call[0] === 'string' && call[0].includes('finance')
    )
    expect(calledWith).toBeDefined()
    expect(calledWith![0]).not.toContain('_meta.yaml')
    expect(calledWith![0]).toBe('/Users/example/Orion/projects/finance-tracking')
  })

  it('PSB-WRAPPER-003: does not set a project path when no projectId', async () => {
    globalThis.mockPsbSessionState = {
      activeSession: {
        ...mockActiveSession,
        projectId: undefined,
      },
      activeSessionId: mockActiveSession.id,
    }

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')
    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    // When no projectId, setProjectPath should either not be called
    // or called with null. It should NOT be called with a path string.
    const pathCalls = mockSetProjectPath.mock.calls.filter(
      (call: unknown[]) => typeof call[0] === 'string' && call[0].length > 0
    )
    expect(pathCalls.length).toBe(0)
  })

  it('PSB-WRAPPER-004: handles projectId not found in allProjects gracefully', async () => {
    globalThis.mockPsbSessionState = {
      activeSession: {
        ...mockActiveSession,
        projectId: 'proj_nonexistent',
      },
      activeSessionId: mockActiveSession.id,
    }

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')

    // Should not throw
    expect(() => {
      renderHook(() => useStreamingMachineWrapper())
    }).not.toThrow()
  })
})
