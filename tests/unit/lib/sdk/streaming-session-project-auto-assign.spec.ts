/**
 * Project Auto-Assign Tests (Spec 9 Task 8C/8D)
 *
 * onProjectContextChange resolves the project (retry + backoff + fallback) then
 * DEFERS the switch: applyLink stores a pending assignment (the event arrives
 * mid-turn, so the switch cannot run yet). applyPendingProjectAssignment — invoked
 * from onSessionComplete AFTER save + runtime stamping, and best-effort on
 * cancel/error — performs the single transactional `switchConversationProject`,
 * keeping the pending on a retryable failure and dropping it on a non-retryable one.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks — must be before imports
// =============================================================================

const mockLoadAllProjects = vi.fn().mockResolvedValue(undefined)
const mockUpdateConversationProjectId = vi.fn().mockResolvedValue(undefined)
const mockSwitchConversationProject = vi.fn().mockResolvedValue(undefined)
const mockMaybeStampRuntimeIdentity = vi.fn().mockResolvedValue(null)
const mockUpdateSessionProject = vi.fn()
const mockResetRuntimeForProjectSwitch = vi.fn()
// #613: session-store state consulted by the applyLink queue-side heuristic.
let mockActiveSession: { conversationId: string; projectId?: string | null } | null = null
let mockRecentSessions: Array<{ conversationId: string; projectId?: string | null }> = []

// Test-local stand-in for the typed ProjectSwitchError (retryable carries the
// keep-vs-drop decision in applyPendingProjectAssignment). Defined via vi.hoisted
// so it is available inside the hoisted vi.mock factory AND to the test bodies.
const { MockProjectSwitchError } = vi.hoisted(() => {
  class MockProjectSwitchError extends Error {
    code: string
    retryable: boolean
    constructor(input: { code: string; message: string; retryable: boolean }) {
      super(input.message)
      this.name = 'ProjectSwitchError'
      this.code = input.code
      this.retryable = input.retryable
    }
  }
  return { MockProjectSwitchError }
})

let mockAllProjects: Array<{ id: string; name: string; path?: string }> = []

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: {
    getState: () => ({
      loadAllProjects: mockLoadAllProjects,
      allProjects: mockAllProjects,
    }),
  },
}))

vi.mock('@/lib/ipc/chat', () => ({
  subscribeToChatEvents: vi.fn().mockResolvedValue(vi.fn()),
}))

vi.mock('@/lib/ipc/conversation', () => ({
  onCompactBoundary: vi.fn().mockResolvedValue(vi.fn()),
  onCompacting: vi.fn().mockResolvedValue(vi.fn()),
  maybeStampRuntimeIdentityFromComplete: (...args: unknown[]) =>
    mockMaybeStampRuntimeIdentity(...args),
  updateConversationProjectId: (...args: unknown[]) => mockUpdateConversationProjectId(...args),
  switchConversationProject: (...args: unknown[]) => mockSwitchConversationProject(...args),
  ProjectSwitchError: MockProjectSwitchError,
}))

vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: {
    register: vi.fn(),
    unregister: vi.fn(),
  },
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      setActiveRequest: vi.fn(),
      updateSessionProject: mockUpdateSessionProject,
      resetRuntimeForProjectSwitch: mockResetRuntimeForProjectSwitch,
      activeSession: mockActiveSession,
      recentSessions: mockRecentSessions,
    }),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}))

import { subscribeToChatEvents } from '@/lib/ipc/chat'
import {
  setupTauriEventSubscription,
  applyPendingProjectAssignment,
  _resetAutoAssignState,
} from '@/lib/sdk/streaming-session/tauri-event-handlers'

// =============================================================================
// Helpers
// =============================================================================

function createMockCtx(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: 'conv-auto-assign',
    getCurrentRequestId: vi.fn().mockReturnValue('req-123'),
    setCurrentRequestId: vi.fn(),
    actor: { send: vi.fn() },
    saveConversationTurn: vi.fn().mockResolvedValue(undefined),
    setProjectPath: vi.fn(),
    ...overrides,
  }
}

/** Capture the onProjectContextChange callback from subscribeToChatEvents */
function captureHandlers() {
  let handlers: Record<string, Function> = {}
  ;(subscribeToChatEvents as any).mockImplementation((cbs: any) => {
    handlers = cbs
    return Promise.resolve(vi.fn())
  })
  return {
    getHandler: (name: string) => handlers[name],
    get handlers() { return handlers },
  }
}

const TEST_PROJECT = {
  id: 'proj_abc',
  name: 'Test Project',
  path: '/Users/example/Orion/projects/test-project/_meta.yaml',
}

const TEST_EVENT = {
  projectSlug: 'test-project',
  projectPath: '/Users/example/Orion/projects/test-project',
}

// =============================================================================
// Test Suite
// =============================================================================

describe('onProjectContextChange (Task 8D: deferred transactional switch)', () => {
  let ctx: ReturnType<typeof createMockCtx>
  let capture: ReturnType<typeof captureHandlers>

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    mockAllProjects = []
    mockActiveSession = null
    mockRecentSessions = []

    // Re-initialize mock implementations (vi.restoreAllMocks resets vi.fn() impls)
    mockLoadAllProjects.mockResolvedValue(undefined)
    mockUpdateConversationProjectId.mockResolvedValue(undefined)
    mockSwitchConversationProject.mockResolvedValue(undefined)
    mockMaybeStampRuntimeIdentity.mockResolvedValue(undefined)

    // Reset module-level state (pendingProjectAssignments Map, activeFallbackListeners Set)
    _resetAutoAssignState()

    // Add __TAURI__ to real window (don't replace it — happy-dom provides window)
    Object.defineProperty(window, '__TAURI__', { value: true, configurable: true })
    vi.spyOn(window, 'addEventListener')
    vi.spyOn(window, 'removeEventListener')
    vi.spyOn(window, 'dispatchEvent').mockImplementation(() => true)

    capture = captureHandlers()
    ctx = createMockCtx()
    setupTauriEventSubscription(ctx as any, new Set())
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (window as any).__TAURI__
  })

  // ─── Phase 1: Resolution + deferral ─────────────────────────────────

  it('defers the switch on first attempt when project already synced', async () => {
    mockAllProjects = [TEST_PROJECT]

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    expect(mockLoadAllProjects).toHaveBeenCalledTimes(1)
    // Deferred: no switch during the mid-turn context change.
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()

    // Applying the pending assignment performs the single transactional switch.
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc')
    expect(mockUpdateSessionProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc', 'Test Project')
    // #609: the runtime is deliberately NOT reset — the Pi session survives a
    // real switch (transcript + runtime_session_id preserved), so clearing the
    // in-memory identity would desync it from the DB and fail-close the next send.
    expect(mockResetRuntimeForProjectSwitch).not.toHaveBeenCalled()
    // setProjectPath is intentionally NOT called — changing cwd mid-session causes
    // SDK session file lookup to fail (session files are stored in cwd-scoped dirs)
    expect(ctx.setProjectPath).not.toHaveBeenCalled()
  })

  it('#613: applyLink skips QUEUEING when the active session already shows the project (queue-side heuristic)', async () => {
    mockAllProjects = [TEST_PROJECT]
    mockActiveSession = { conversationId: 'conv-auto-assign', projectId: 'proj_abc' }

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    // Nothing queued → the later apply is a no-op with no IPC.
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
    expect(mockUpdateSessionProject).not.toHaveBeenCalled()
  })

  it('#613: a QUEUED assignment always dispatches — the store never cancels persisted work (DB arbitrates)', async () => {
    // Queue while the store doesn't know the conversation…
    mockAllProjects = [TEST_PROJECT]
    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    // …then the store CLAIMS the conversation is already in the target
    // project. Pre-#613 this deleted the pending assignment without any IPC —
    // if the store was stale vs the DB, a genuinely-needed switch was
    // permanently destroyed. Post-#613 the dispatch always runs; the Rust
    // command's in-transaction no-op is the authority for "already assigned".
    mockRecentSessions = [{ conversationId: 'conv-auto-assign', projectId: 'proj_abc' }]

    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc')
  })

  it('retries and finds project on second attempt after 200ms (then defers)', async () => {
    let callCount = 0
    mockLoadAllProjects.mockImplementation(async () => {
      callCount++
      if (callCount >= 2) {
        mockAllProjects = [TEST_PROJECT]
      }
    })

    const handler = capture.getHandler('onProjectContextChange')
    const promise = handler(TEST_EVENT)

    await vi.advanceTimersByTimeAsync(200)
    await promise

    expect(mockLoadAllProjects).toHaveBeenCalledTimes(2) // initial + 1 retry
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc')
  })

  it('retries and finds project on third attempt after 500ms (then defers)', async () => {
    let callCount = 0
    mockLoadAllProjects.mockImplementation(async () => {
      callCount++
      if (callCount >= 3) {
        mockAllProjects = [TEST_PROJECT]
      }
    })

    const handler = capture.getHandler('onProjectContextChange')
    const promise = handler(TEST_EVENT)

    await vi.advanceTimersByTimeAsync(200)  // first retry
    await vi.advanceTimersByTimeAsync(500)  // second retry
    await promise

    expect(mockLoadAllProjects).toHaveBeenCalledTimes(3) // initial + 2 retries
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).toHaveBeenCalled()
    expect(ctx.setProjectPath).not.toHaveBeenCalled()
  })

  it('emits project-auto-assign-failed after all retries exhausted (no pending stored)', async () => {
    mockAllProjects = []

    const handler = capture.getHandler('onProjectContextChange')
    const promise = handler(TEST_EVENT)

    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000)
    await promise

    expect(mockLoadAllProjects).toHaveBeenCalledTimes(4) // initial + 3 retries

    // No project resolved → nothing pending → applying is a no-op.
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()

    const dispatchCalls = (window.dispatchEvent as any).mock.calls
    const failedEvent = dispatchCalls.find(
      (call: any[]) => call[0] instanceof CustomEvent && call[0].type === 'project-auto-assign-failed'
    )
    expect(failedEvent).toBeDefined()
    expect(failedEvent[0].detail).toEqual({
      projectSlug: 'test-project',
      projectPath: '/Users/example/Orion/projects/test-project',
      conversationId: 'conv-auto-assign',
    })
  })

  it('wraps errors in try/catch (no unhandled rejections)', async () => {
    mockLoadAllProjects.mockRejectedValue(new Error('DB connection failed'))

    const handler = capture.getHandler('onProjectContextChange')
    await expect(handler(TEST_EVENT)).resolves.toBeUndefined()
  })

  // ─── Pre-mortem tiger: segment-aware matching ───────────────────────

  it('does NOT match substring slugs (segment-aware matching)', async () => {
    mockAllProjects = [{
      id: 'proj_wrong',
      name: 'AI Research',
      path: '/Users/example/Orion/projects/ai-research/_meta.yaml',
    }]

    const handler = capture.getHandler('onProjectContextChange')
    const promise = handler({ projectSlug: 'ai', projectPath: '/Users/example/Orion/projects/ai' })

    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000)
    await promise

    // Not matched → nothing pending → no switch.
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
  })

  it('DOES match exact segment slugs (then defers)', async () => {
    mockAllProjects = [{
      id: 'proj_ai',
      name: 'AI Project',
      path: '/Users/example/Orion/projects/ai/_meta.yaml',
    }]

    const handler = capture.getHandler('onProjectContextChange')
    await handler({ projectSlug: 'ai', projectPath: '/Users/example/Orion/projects/ai' })

    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_ai')
  })

  // ─── Phase 2: Deferred assignment via the single switch IPC ─────────

  it('applyPendingProjectAssignment performs the transactional switch + store sync', async () => {
    mockAllProjects = [TEST_PROJECT]

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    await applyPendingProjectAssignment('conv-auto-assign')

    expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc')
    expect(mockUpdateSessionProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc', 'Test Project')
    // #609: the runtime is deliberately NOT reset — the Pi session survives a
    // real switch (transcript + runtime_session_id preserved), so clearing the
    // in-memory identity would desync it from the DB and fail-close the next send.
    expect(mockResetRuntimeForProjectSwitch).not.toHaveBeenCalled()
    expect(ctx.setProjectPath).not.toHaveBeenCalled()
  })

  it('cleans up pending assignment map after a successful application', async () => {
    mockAllProjects = [TEST_PROJECT]

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    await applyPendingProjectAssignment('conv-auto-assign')

    // Second call should be a no-op (entry deleted on success)
    mockSwitchConversationProject.mockClear()
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
  })

  it('KEEPS the pending assignment on a retryable switch failure (retries next turn)', async () => {
    mockAllProjects = [TEST_PROJECT]

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    // A follow-up turn holds the lease → retryable failure.
    mockSwitchConversationProject.mockRejectedValueOnce(
      new MockProjectSwitchError({
        code: 'PROJECT_SWITCH_ACTIVE_QUERY',
        message: 'active query',
        retryable: true,
      }),
    )
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockUpdateSessionProject).not.toHaveBeenCalled()

    // Pending kept → the next terminal turn retries and succeeds.
    mockSwitchConversationProject.mockResolvedValueOnce(undefined)
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).toHaveBeenCalledTimes(2)
    expect(mockUpdateSessionProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc', 'Test Project')
  })

  it('DROPS the pending assignment on a non-retryable switch failure', async () => {
    mockAllProjects = [TEST_PROJECT]

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    mockSwitchConversationProject.mockRejectedValueOnce(
      new MockProjectSwitchError({
        code: 'PROJECT_SWITCH_NOT_FOUND',
        message: 'never persisted',
        retryable: false,
      }),
    )
    await applyPendingProjectAssignment('conv-auto-assign')

    // Dropped → the next apply is a no-op.
    mockSwitchConversationProject.mockClear()
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
  })

  it('handles a non-typed switch failure gracefully (drops, no throw)', async () => {
    mockAllProjects = [TEST_PROJECT]

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    mockSwitchConversationProject.mockRejectedValue(new Error('DB locked'))
    await expect(
      applyPendingProjectAssignment('conv-auto-assign')
    ).resolves.toBeUndefined()

    // Non-typed error is treated as non-retryable → dropped.
    mockSwitchConversationProject.mockClear()
    mockSwitchConversationProject.mockResolvedValue(undefined)
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
  })

  // ─── Phase 4: Fallback listener ───────────────────────────────────

  it('registers para-entity-synced listener after retry exhaustion', async () => {
    mockAllProjects = []

    const handler = capture.getHandler('onProjectContextChange')
    const promise = handler(TEST_EVENT)

    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000)
    await promise

    expect(window.addEventListener).toHaveBeenCalledWith(
      'para-entity-synced',
      expect.any(Function)
    )
  })

  it('auto-removes listener after 30s timeout', async () => {
    mockAllProjects = []

    const handler = capture.getHandler('onProjectContextChange')
    const promise = handler(TEST_EVENT)

    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000)
    await promise

    await vi.advanceTimersByTimeAsync(30_000)

    expect(window.removeEventListener).toHaveBeenCalledWith(
      'para-entity-synced',
      expect.any(Function)
    )
  })

  it('defers the switch when para-entity-synced fires after retries failed', async () => {
    mockAllProjects = []

    const handler = capture.getHandler('onProjectContextChange')
    const promise = handler(TEST_EVENT)

    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000)
    await promise

    const addListenerCalls = (window.addEventListener as any).mock.calls
    const syncedCall = addListenerCalls.find(
      (call: any[]) => call[0] === 'para-entity-synced'
    )
    expect(syncedCall).toBeDefined()
    const syncedCallback = syncedCall[1] as (e: Event) => Promise<void>

    // paraSync completes — project appears; applyLink stores the pending switch.
    mockAllProjects = [TEST_PROJECT]
    await syncedCallback(new CustomEvent('para-entity-synced', {
      detail: { entityType: 'project', path: TEST_PROJECT.path, entityName: TEST_PROJECT.name },
    }))

    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc')
  })

  it('ignores non-project entity types in fallback listener', async () => {
    mockAllProjects = []

    const handler = capture.getHandler('onProjectContextChange')
    const promise = handler(TEST_EVENT)

    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000)
    await promise

    const addListenerCalls = (window.addEventListener as any).mock.calls
    const syncedCall = addListenerCalls.find(
      (call: any[]) => call[0] === 'para-entity-synced'
    )
    expect(syncedCall).toBeDefined()
    const syncedCallback = syncedCall[1] as (e: Event) => Promise<void>

    await syncedCallback(new CustomEvent('para-entity-synced', {
      detail: { entityType: 'area', path: '/some/area', entityName: 'Health' },
    }))

    // Not a project → nothing pending → no switch.
    await applyPendingProjectAssignment('conv-auto-assign')
    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
  })

  // ─── C1 fix: Listener dedup guard ─────────────────────────────────

  it('does NOT accumulate fallback listeners on repeated retry exhaustion', async () => {
    mockAllProjects = []

    const handler = capture.getHandler('onProjectContextChange')

    const p1 = handler(TEST_EVENT)
    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000)
    await p1

    const p2 = handler(TEST_EVENT)
    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000)
    await p2

    const addListenerCalls = (window.addEventListener as any).mock.calls.filter(
      (call: any[]) => call[0] === 'para-entity-synced'
    )
    expect(addListenerCalls).toHaveLength(1)
  })

  // ─── Pending assignment applied on cancel/error (best-effort) ──────

  it('applies pending assignment on session cancellation', async () => {
    mockAllProjects = [TEST_PROJECT]

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    const subscribeCalls = (subscribeToChatEvents as any).mock.calls
    const handlers = subscribeCalls[0]?.[0]
    expect(handlers?.onSessionCancelled).toBeDefined()

    await handlers.onSessionCancelled({ requestId: 'req-123' })

    expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc')
  })

  it('applies pending assignment on session error', async () => {
    mockAllProjects = [TEST_PROJECT]

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    const subscribeCalls = (subscribeToChatEvents as any).mock.calls
    const handlers = subscribeCalls[0]?.[0]
    expect(handlers?.onError).toBeDefined()

    await handlers.onError({ requestId: 'req-123', code: 'ERR', message: 'Something failed' })

    expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc')
  })

  // ─── Deferred apply survives saveConversationTurn failure; stamp precedes switch ──

  it('applies pending assignment even when saveConversationTurn throws (after the stamp)', async () => {
    mockAllProjects = [TEST_PROJECT]

    const handler = capture.getHandler('onProjectContextChange')
    await handler(TEST_EVENT)

    ctx.saveConversationTurn.mockRejectedValue(new Error('DB locked'))

    const subscribeCalls = (subscribeToChatEvents as any).mock.calls
    const handlers = subscribeCalls[0]?.[0]
    expect(handlers?.onSessionComplete).toBeDefined()

    await handlers.onSessionComplete({
      requestId: 'req-123',
      sessionId: 'sdk-session-1',
      costUsd: 0.01,
      tokenCount: 100,
      durationMs: 500,
    }).catch(() => {})

    expect(mockSwitchConversationProject).toHaveBeenCalledWith('conv-auto-assign', 'proj_abc')
    expect(mockMaybeStampRuntimeIdentity).toHaveBeenCalledOnce()
    // Runtime identity is stamped BEFORE the deferred switch archives + nulls it.
    expect(mockMaybeStampRuntimeIdentity.mock.invocationCallOrder[0]).toBeLessThan(
      mockSwitchConversationProject.mock.invocationCallOrder[0],
    )
  })

  // ─── Subscriptions cleanup removes fallback listener ──────────────

  it('cleans up fallback listener when subscriptions are disposed before 30s', async () => {
    mockAllProjects = []

    const subscriptionsSet = new Set<() => void>()
    const ctxLocal = createMockCtx()
    const captureLocal = captureHandlers()
    setupTauriEventSubscription(ctxLocal as any, subscriptionsSet)

    const handler = captureLocal.getHandler('onProjectContextChange')
    const promise = handler(TEST_EVENT)

    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000)
    await promise

    expect(window.addEventListener).toHaveBeenCalledWith('para-entity-synced', expect.any(Function))

    for (const cleanup of subscriptionsSet) {
      cleanup()
    }

    expect(window.removeEventListener).toHaveBeenCalledWith('para-entity-synced', expect.any(Function))
  })
})

describe('applyPendingProjectAssignment (standalone)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    _resetAutoAssignState()
  })

  it('is a no-op when no pending assignment exists', async () => {
    await applyPendingProjectAssignment('conv-no-pending')

    expect(mockSwitchConversationProject).not.toHaveBeenCalled()
  })
})
