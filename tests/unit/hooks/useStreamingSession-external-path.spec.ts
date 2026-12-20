/**
 * useStreamingSession External Path Tests
 * Phase 6: Wire external path through SDK backend
 *
 * Tests verify:
 * 1. Session restore uses externalPath when project has one
 * 2. Session restore falls back to getProjectDir when no externalPath
 * 3. Project switch uses externalPath when project has one
 * 4. Project switch falls back to getProjectDir when no externalPath
 * 5. externalPath takes precedence even when project.path also exists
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
    activityStream: [],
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

// Track getProjectDir calls
const mockGetProjectDir = vi.fn().mockImplementation((path: string) =>
  path.replace(/[/\\]_meta\.yaml$/, '')
)

vi.mock('@/lib/para/project-path', () => ({
  getProjectDir: mockGetProjectDir,
}))

// Mock active session
const mockActiveSession = {
  id: 'session-ext-test',
  sdkSessionId: null as string | null,
  conversationId: 'conv_ext_test',
  displayName: 'External Path Test Session',
  type: 'adhoc' as const,
  lastActive: '2026-03-23T10:00:00Z',
  messageCount: 0,
  messages: [],
  projectId: undefined as string | undefined,
  projectName: undefined as string | undefined,
  projectSwitchPending: false,
}

// Use globalThis for mutable state
declare global {
  // eslint-disable-next-line no-var
  var mockExtSessionState: {
    activeSession: typeof mockActiveSession | null
    activeSessionId: string | null
    updateActiveSessionTitle?: (id: string, title: string) => void
    setActiveRequest?: (id: string | null) => void
  }
  // eslint-disable-next-line no-var
  var mockExtProjectState: {
    allProjects: Array<{ id: string; path: string; name: string; externalPath?: string | null }>
  }
}

globalThis.mockExtSessionState = {
  activeSession: null,
  activeSessionId: null,
  updateActiveSessionTitle: vi.fn(),
  setActiveRequest: vi.fn(),
}

globalThis.mockExtProjectState = {
  allProjects: [],
}

// Mock session store
const mockUseSessionStore = Object.assign(
  vi.fn((selector?: (state: typeof globalThis.mockExtSessionState) => unknown) => {
    const state = globalThis.mockExtSessionState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => globalThis.mockExtSessionState,
  }
)

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: mockUseSessionStore,
}))

// Mock project store
const mockUseProjectStore = Object.assign(
  vi.fn((selector?: (state: typeof globalThis.mockExtProjectState) => unknown) => {
    const state = globalThis.mockExtProjectState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => globalThis.mockExtProjectState,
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

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: {
    getState: vi.fn().mockReturnValue({ accessMode: 'sandboxed', getAccessMode: () => 'sandboxed' }),
  },
}))

// =============================================================================
// Test Suite
// =============================================================================

describe('useStreamingSession External Path Resolution (Phase 6)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mockTauriWindow()

    globalThis.mockExtProjectState = {
      allProjects: [
        {
          id: 'proj_internal',
          path: '/Users/example/Orion/vaults/uid123/Projects/my-project/_meta.yaml',
          name: 'Internal Project',
          externalPath: null,
        },
        {
          id: 'proj_external',
          path: '/Users/example/Orion/vaults/uid123/Projects/linked-repo/_meta.yaml',
          name: 'Linked External Repo',
          externalPath: '/Users/example/Desktop/my-repo',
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

  // -------------------------------------------------------------------------
  // Site A: Session Restore
  // -------------------------------------------------------------------------

  it('EXT-PATH-001: uses externalPath on session restore when project has one', async () => {
    globalThis.mockExtSessionState = {
      activeSession: {
        ...mockActiveSession,
        projectId: 'proj_external',
        sdkSessionId: 'sdk_ext_restore',
      },
      activeSessionId: mockActiveSession.id,
    }

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')
    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    // Should use the externalPath directly, NOT getProjectDir
    expect(mockSetProjectPath).toHaveBeenCalledWith('/Users/example/Desktop/my-repo')
  })

  it('EXT-PATH-002: falls back to getProjectDir on restore when no externalPath', async () => {
    globalThis.mockExtSessionState = {
      activeSession: {
        ...mockActiveSession,
        projectId: 'proj_internal',
        sdkSessionId: 'sdk_int_restore',
      },
      activeSessionId: mockActiveSession.id,
    }

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')
    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    // Should use getProjectDir for internal projects (strips _meta.yaml)
    expect(mockSetProjectPath).toHaveBeenCalledWith(
      '/Users/example/Orion/vaults/uid123/Projects/my-project'
    )
  })

  // -------------------------------------------------------------------------
  // Site B: Project Switch
  // -------------------------------------------------------------------------

  it('EXT-PATH-003: uses externalPath on project switch when project has one', async () => {
    // Start with no project
    globalThis.mockExtSessionState = {
      activeSession: {
        ...mockActiveSession,
        projectId: undefined,
      },
      activeSessionId: mockActiveSession.id,
    }

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')
    const { rerender } = renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    // Now switch to external project
    mockSetProjectPath.mockClear()
    globalThis.mockExtSessionState = {
      ...globalThis.mockExtSessionState,
      activeSession: {
        ...mockActiveSession,
        projectId: 'proj_external',
      },
    }

    // Re-render to trigger useEffect
    rerender()

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    const pathCalls = mockSetProjectPath.mock.calls.filter(
      (call: unknown[]) => typeof call[0] === 'string' && (call[0] as string).length > 0
    )

    // Should have been called with the external path
    const hasExternalPath = pathCalls.some(
      (call: unknown[]) => call[0] === '/Users/example/Desktop/my-repo'
    )
    expect(hasExternalPath).toBe(true)
  })

  it('EXT-PATH-004: uses getProjectDir on project switch for internal project', async () => {
    // Start with no project
    globalThis.mockExtSessionState = {
      activeSession: {
        ...mockActiveSession,
        projectId: undefined,
      },
      activeSessionId: mockActiveSession.id,
    }

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')
    const { rerender } = renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    // Now switch to internal project
    mockSetProjectPath.mockClear()
    globalThis.mockExtSessionState = {
      ...globalThis.mockExtSessionState,
      activeSession: {
        ...mockActiveSession,
        projectId: 'proj_internal',
      },
    }

    rerender()

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    const pathCalls = mockSetProjectPath.mock.calls.filter(
      (call: unknown[]) => typeof call[0] === 'string' && (call[0] as string).includes('my-project')
    )

    // Should have been called with stripped vault path (no _meta.yaml)
    const hasInternalPath = pathCalls.some(
      (call: unknown[]) => call[0] === '/Users/example/Orion/vaults/uid123/Projects/my-project'
    )
    expect(hasInternalPath).toBe(true)
  })

  it('EXT-PATH-005: externalPath takes precedence over project.path', async () => {
    // A project that has both path and externalPath should use externalPath
    globalThis.mockExtSessionState = {
      activeSession: {
        ...mockActiveSession,
        projectId: 'proj_external',
      },
      activeSessionId: mockActiveSession.id,
    }

    const { useStreamingMachineWrapper } = await import('@/hooks/useStreamingMachineWrapper')
    renderHook(() => useStreamingMachineWrapper())

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
    })

    // Should NOT have been called with the vault path
    const vaultPathCalls = mockSetProjectPath.mock.calls.filter(
      (call: unknown[]) => typeof call[0] === 'string' && (call[0] as string).includes('linked-repo')
    )
    expect(vaultPathCalls.length).toBe(0)

    // Should have been called with external path
    expect(mockSetProjectPath).toHaveBeenCalledWith('/Users/example/Desktop/my-repo')
  })
})
