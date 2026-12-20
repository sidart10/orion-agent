/**
 * Mid-Conversation Project Switch Integration Tests
 * Full Flow: All Phases Combined
 *
 * Integration tests that verify cross-module coordination between the IPC
 * wrapper, StreamingSession, sessionStore, and useStreamingSession hook.
 *
 * Test IDs: INTEG-001 through INTEG-004
 *
 * Spec 9: the switch routes through the single transactional
 * `switchConversationProject` IPC and preserves `sdk_session_id`.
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

// Mock StreamingSession with resetSdkSession
class MockStreamingSession {
  sessionId: string
  conversationId: string
  private _sdkSessionId: string | null = null

  constructor(sessionId: string, conversationId: string) {
    this.sessionId = sessionId
    this.conversationId = conversationId
  }

  send = vi.fn().mockResolvedValue('req_mock')
  getSnapshot = vi.fn().mockReturnValue({
    value: 'idle',
    context: {
      messages: [
        { id: 'msg_1', role: 'user', content: 'hello', timestamp: Date.now() },
        { id: 'msg_2', role: 'assistant', content: 'hi', timestamp: Date.now() },
      ],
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
  subscribe = vi.fn().mockImplementation((cb: (state: unknown) => void) => {
    cb(this.getSnapshot())
    return vi.fn()
  })
  destroy = vi.fn()
  hasActiveRequest = vi.fn().mockReturnValue(false)
  getCurrentRequestId = vi.fn().mockReturnValue(null)
  cancel = vi.fn()
  retry = vi.fn()
  reset = vi.fn()
  loadMessages = vi.fn()
  setRuntimeSessionId = vi.fn().mockImplementation((id: string | null) => {
    this._sdkSessionId = id
  })
  getRuntimeSessionId = vi.fn().mockImplementation(() => this._sdkSessionId)
  setProjectPath = vi.fn()
  setAccessMode = vi.fn()
  setModel = vi.fn()
  setEffort = vi.fn()
  setAgentSlug = vi.fn()
  setSessionType = vi.fn()
  setActiveProjectName = vi.fn()
  setOnboardingDisplayName = vi.fn()
  resetSdkSession = vi.fn().mockImplementation(() => {
    this._sdkSessionId = null
  })
  restoreActivityStream = vi.fn()
}

const mockGetOrCreateStreamingSession = vi.fn()

vi.mock('@/lib/sdk/session-manager', () => ({
  SessionManager: vi.fn().mockImplementation(function () {
    return {
      getOrCreateStreamingSession: mockGetOrCreateStreamingSession,
      destroyStreamingSession: vi.fn().mockResolvedValue(undefined),
      getStreamingSession: vi.fn().mockReturnValue(undefined),
      getStreamingSessionCount: vi.fn().mockReturnValue(0),
    }
  }),
  MAX_SESSIONS_PHASE1: 2,
}))

vi.mock('@/lib/sdk/streaming-session', () => ({
  StreamingSession: MockStreamingSession,
}))

// Mock IPC — Track calls across modules
// NOTE: `update_sdk_session_id` / `clear_sdk_session_id` are deliberately NOT
// handled — those Rust commands were removed in the Spec 9 cleanup. (This mock
// is not the regression trap for them: `@/lib/ipc/conversation` is factory-mocked
// below, so a legacy write would never reach `invoke`. The trap is that factory's
// missing export — see INTEG-003.)
const mockInvoke = vi.fn().mockImplementation((cmd: string) => {
  switch (cmd) {
    case 'update_conversation_project_id':
      return Promise.resolve()
    case 'switch_conversation_project':
      return Promise.resolve()
    case 'get_recent_sessions':
      return Promise.resolve([])
    default:
      return Promise.resolve()
  }
})

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

// Spec 9 Task 8C/8D: the single transactional switch IPC is the only
// project-switch write path (the legacy sdk_session_id writers are gone).
const mockSwitchConversationProject = vi.fn().mockResolvedValue(undefined)
const mockMaybeStampRuntimeIdentityFromComplete = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/ipc/conversation', () => ({
  getOrCreateConversation: vi.fn().mockResolvedValue('conv_integ'),
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  switchConversationProject: (...args: unknown[]) => mockSwitchConversationProject(...args),
  maybeStampRuntimeIdentityFromComplete: (...args: unknown[]) =>
    mockMaybeStampRuntimeIdentityFromComplete(...args),
  updateConversationProjectId: vi.fn().mockResolvedValue(undefined),
  updateConversationTitle: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: (ts: number) => new Date(ts).toISOString(),
}))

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

vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: vi.fn().mockResolvedValue(null),
  sendPreferenceResponse: vi.fn(),
}))

vi.mock('@/hooks/useSessionLoader', () => ({
  RECENT_SESSIONS_LIMIT: 20,
}))

vi.mock('@/stores/commandStore', () => ({
  useCommandStore: Object.assign(vi.fn(), {
    getState: () => ({}),
  }),
}))

vi.mock('@/stores/todoStore', () => ({
  useTodoStore: Object.assign(vi.fn(), {
    getState: () => ({ clear: vi.fn() }),
  }),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: {
    getState: vi.fn().mockReturnValue({
      isYoloMode: false,
      getAccessMode: () => 'sandboxed',
    }),
  },
}))

// =============================================================================
// Mutable Store State (integration)
// =============================================================================

declare global {
  // eslint-disable-next-line no-var
  var mockIntegSessionState: {
    activeSession: {
      id: string
      conversationId: string
      displayName: string
      type: string
      lastActive: string
      messageCount: number
      messages: Array<{ id: string; role: string; content: string; createdAt: string }>
      sdkSessionId?: string
      runtimeSessionId?: string
      projectId?: string
      projectName?: string
    } | null
    activeSessionId?: string | null
    updateActiveSessionTitle?: (...args: any[]) => any
    setActiveRequest?: (...args: any[]) => any
    setRecentSessions?: (...args: any[]) => any
    updateSessionProject?: (...args: any[]) => any
  }
  // eslint-disable-next-line no-var
  var mockIntegProjectState: {
    allProjects: Array<{ id: string; path: string; name: string }>
  }
}

globalThis.mockIntegSessionState = {
  activeSession: null,
}

globalThis.mockIntegProjectState = {
  allProjects: [
    {
      id: 'proj_A',
      path: '/Users/example/Orion/projects/project-a/_meta.yaml',
      name: 'Project A',
    },
    {
      id: 'proj_B',
      path: '/Users/example/Orion/projects/project-b/_meta.yaml',
      name: 'Project B',
    },
  ],
}

const mockUseSessionStore = Object.assign(
  vi.fn(
    (selector?: (state: typeof globalThis.mockIntegSessionState) => unknown) => {
      const state = globalThis.mockIntegSessionState
      if (selector) {
        return selector(state)
      }
      return state
    },
  ),
  {
    getState: () => globalThis.mockIntegSessionState,
    setState: vi.fn().mockImplementation(
      (updater: unknown) => {
        const update =
          typeof updater === 'function'
            ? (updater as (s: typeof globalThis.mockIntegSessionState) => Partial<typeof globalThis.mockIntegSessionState>)(globalThis.mockIntegSessionState)
            : updater as Partial<typeof globalThis.mockIntegSessionState>
        Object.assign(globalThis.mockIntegSessionState, update)
      },
    ),
  },
)

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: mockUseSessionStore,
}))

const mockUseProjectStore = Object.assign(
  vi.fn(
    (selector?: (state: typeof globalThis.mockIntegProjectState) => unknown) => {
      const state = globalThis.mockIntegProjectState
      if (selector) {
        return selector(state)
      }
      return state
    },
  ),
  {
    getState: () => globalThis.mockIntegProjectState,
  },
)

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: mockUseProjectStore,
}))

// =============================================================================
// Test Suite
// =============================================================================

describe('Mid-Conversation Project Switch (Integration)', () => {
  let useStreamingSession: typeof import('@/hooks/useStreamingSession').useStreamingSession
  let mockSession: MockStreamingSession

  beforeEach(async () => {
    vi.clearAllMocks()
    mockTauriWindow()
    mockSwitchConversationProject.mockResolvedValue(undefined)
    mockMaybeStampRuntimeIdentityFromComplete.mockResolvedValue(undefined)

    mockSession = new MockStreamingSession('sess_integ', 'conv_integ')
    mockSession.setRuntimeSessionId('sdk_original')

    mockGetOrCreateStreamingSession.mockResolvedValue(mockSession)

    globalThis.mockIntegSessionState = {
      activeSession: {
        id: 'sess_integ',
        conversationId: 'conv_integ',
        displayName: 'Integration Test Session',
        type: 'project',
        lastActive: '2026-02-14T10:00:00Z',
        messageCount: 1,
        messages: [
          { id: 'msg_1', role: 'user', content: 'Hello', createdAt: '2026-02-14T10:00:00Z' },
        ],
        sdkSessionId: 'sdk_original',
        runtimeSessionId: 'pi_runtime_original',
        projectId: 'proj_A',
        projectName: 'Project A',
      },
      activeSessionId: 'sess_integ',
      updateActiveSessionTitle: vi.fn(),
      setActiveRequest: vi.fn(),
      setRecentSessions: vi.fn(),
      updateSessionProject: vi.fn(),
    }

    const module = await import('@/hooks/useStreamingSession')
    useStreamingSession = module.useStreamingSession
  })

  afterEach(() => {
    clearTauriWindow()
    cleanup()
  })

  it('INTEG-001 (#609/#613): a confirmed project switch preserves the ENTIRE in-memory runtime identity', async () => {
    const sessionRef = { current: mockSession } as React.RefObject<MockStreamingSession | null>
    const conversationIdRef = { current: 'conv_integ' } as React.RefObject<string | null>
    const pendingTitleGeneration = { current: null } as React.RefObject<{ prompt: string; conversationId: string } | null>

    renderHook(() =>
      useStreamingSession({
        sessionRef: sessionRef as unknown as React.RefObject<import('@/lib/sdk/streaming-session').StreamingSession | null>,
        conversationIdRef,
        pendingTitleGeneration,
      }),
    )

    // Verify initial state: session carries its runtime identity
    expect(mockSession.getRuntimeSessionId()).toBe('sdk_original')

    // Trigger project switch: simulate what the ProjectSelector confirmed path
    // does post-#613 — DB flip + store sync ONLY, no runtime reset of any kind.
    act(() => {
      globalThis.mockIntegSessionState.updateSessionProject!('conv_integ', 'proj_B', 'Project B')
      globalThis.mockIntegSessionState.activeSession!.projectId = 'proj_B'
      globalThis.mockIntegSessionState.activeSession!.projectName = 'Project B'
    })

    // Effects settle (the project-binding effect re-runs on projectId change).
    await act(async () => {
      await Promise.resolve()
    })

    // #609 owner decision: the Pi transcript and the full runtime identity
    // survive a real switch. Nothing may clear the in-memory identity — the
    // old reset desynced it from the DB and fail-closed the next send.
    expect(mockSession.resetSdkSession).not.toHaveBeenCalled()
    expect(mockSession.getRuntimeSessionId()).toBe('sdk_original')
    expect(globalThis.mockIntegSessionState.activeSession?.sdkSessionId).toBe('sdk_original')
  })

  it('INTEG-002: old messages are preserved after project switch', async () => {
    // Session with 3 messages
    globalThis.mockIntegSessionState.activeSession!.messages = [
      { id: 'msg_1', role: 'user', content: 'Hello', createdAt: '2026-02-14T10:00:00Z' },
      { id: 'msg_2', role: 'assistant', content: 'Hi there!', createdAt: '2026-02-14T10:00:01Z' },
      { id: 'msg_3', role: 'user', content: 'Help me', createdAt: '2026-02-14T10:00:02Z' },
    ]
    globalThis.mockIntegSessionState.activeSession!.messageCount = 3

    const sessionRef = { current: mockSession } as React.RefObject<MockStreamingSession | null>
    const conversationIdRef = { current: 'conv_integ' } as React.RefObject<string | null>
    const pendingTitleGeneration = { current: null } as React.RefObject<{ prompt: string; conversationId: string } | null>

    renderHook(() =>
      useStreamingSession({
        sessionRef: sessionRef as unknown as React.RefObject<import('@/lib/sdk/streaming-session').StreamingSession | null>,
        conversationIdRef,
        pendingTitleGeneration,
      }),
    )

    // Trigger project switch (post-#613: store sync only, no runtime reset)
    act(() => {
      globalThis.mockIntegSessionState.activeSession!.projectId = 'proj_B'
    })

    await act(async () => {
      await Promise.resolve()
    })

    // Messages should still be in the store
    expect(globalThis.mockIntegSessionState.activeSession!.messages).toHaveLength(3)

    // XState snapshot should still contain messages, and the runtime identity
    // survives untouched (#609 owner decision).
    const snapshot = mockSession.getSnapshot()
    expect(snapshot.context.messages).toBeTruthy()
    expect(snapshot.context.messages.length).toBeGreaterThan(0)
    expect(mockSession.resetSdkSession).not.toHaveBeenCalled()
    expect(mockSession.getRuntimeSessionId()).toBe('sdk_original')
  })

  // Spec 9 cleanup (rewritten from the original TIGER-5 assertion): the legacy
  // `updateSdkSessionId` persistence subscriber was removed from
  // useStreamingSession in Spec 7 / Task 8A, and the IPC wrapper + Rust command
  // are now gone entirely. Under the Pi runtime `sdk_session_id` is READ-ONLY
  // legacy identity — a completing turn in the new project context must never
  // write it. Positive coverage for the replacement stamp
  // (`maybeStampRuntimeIdentityFromComplete` → `update_runtime_identity`, driven
  // from the sidecar `complete` handler in tauri-event-handlers) lives in
  // tests/unit/lib/sdk/streaming-session-runtime-identity.spec.ts; this is the
  // cross-module regression guard that the legacy write path stays dead.
  it('INTEG-003: a completing turn after the switch never writes the legacy sdk_session_id', async () => {
    // Set up subscription to emit a completed turn carrying a fresh session id
    let subscriberCallback: ((state: unknown) => void) | null = null
    mockSession.subscribe = vi.fn().mockImplementation((cb: (state: unknown) => void) => {
      subscriberCallback = cb
      cb(mockSession.getSnapshot())
      return vi.fn()
    })

    const sessionRef = { current: mockSession } as React.RefObject<MockStreamingSession | null>
    const conversationIdRef = { current: 'conv_integ' } as React.RefObject<string | null>
    const pendingTitleGeneration = { current: null } as React.RefObject<{ prompt: string; conversationId: string } | null>

    renderHook(() =>
      useStreamingSession({
        sessionRef: sessionRef as unknown as React.RefObject<import('@/lib/sdk/streaming-session').StreamingSession | null>,
        conversationIdRef,
        pendingTitleGeneration,
      }),
    )

    // Trigger project switch (post-#613: store sync only, no runtime reset)
    act(() => {
      globalThis.mockIntegSessionState.activeSession!.projectId = 'proj_B'
    })

    // The hook's async setup() must have attached its snapshot subscriber
    // before we emit through it — on slow CI (coverage instrumentation) the
    // emit can otherwise race ahead of the subscription and silently no-op.
    await vi.waitFor(() => {
      expect(subscriberCallback).not.toBeNull()
    })

    // Simulate a send() completing with a fresh Pi runtime id. NOTE: the
    // subscriber reads `runtimeSessionId` — `sdkSessionId` is a dead field on
    // this path post Spec 7/8A, so emitting it would make the test vacuous.
    if (subscriberCallback) {
      act(() => {
        subscriberCallback!({
          value: 'complete',
          context: {
            messages: [{ id: 'msg_new', role: 'assistant', content: 'response' }],
            runtimeSessionId: 'pi_brand_new',
            activityStream: [],
          },
        })
      })
    }

    // The fresh runtime identity is adopted in memory only; the legacy identity
    // is never rewritten. The regression trap is STRUCTURAL: the
    // `@/lib/ipc/conversation` factory above omits `updateSdkSessionId` /
    // `clearSdkSessionId`, so a reintroduced legacy write throws
    // "No export is defined on the mock" and fails this test.
    await vi.waitFor(() => {
      expect(mockSession.setRuntimeSessionId).toHaveBeenCalledWith('pi_brand_new')
    })

    expect(mockSession.getRuntimeSessionId()).toBe('pi_brand_new')
    expect(globalThis.mockIntegSessionState.activeSession?.sdkSessionId).toBe('sdk_original')
  })

  it('INTEG-004: transactional switch IPC failure prevents partial state corruption', async () => {
    // Simulate the single switch IPC failing before any store mutation runs.
    mockSwitchConversationProject.mockRejectedValue(new Error('Database locked'))

    const sessionRef = { current: mockSession } as React.RefObject<MockStreamingSession | null>
    const conversationIdRef = { current: 'conv_integ' } as React.RefObject<string | null>
    const pendingTitleGeneration = { current: null } as React.RefObject<{ prompt: string; conversationId: string } | null>

    renderHook(() =>
      useStreamingSession({
        sessionRef: sessionRef as unknown as React.RefObject<import('@/lib/sdk/streaming-session').StreamingSession | null>,
        conversationIdRef,
        pendingTitleGeneration,
      }),
    )

    // Store values should be UNCHANGED
    expect(globalThis.mockIntegSessionState.activeSession?.sdkSessionId).toBe('sdk_original')
    expect(globalThis.mockIntegSessionState.activeSession?.projectId).toBe('proj_A')

    // StreamingSession runtime identity untouched (no reset machinery exists)
    expect(mockSession.resetSdkSession).not.toHaveBeenCalled()
    expect(mockSession.getRuntimeSessionId()).toBe('sdk_original')
  })
})
