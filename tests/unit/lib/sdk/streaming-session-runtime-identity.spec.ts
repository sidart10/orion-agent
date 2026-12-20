import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockSubscribeToChatEvents = vi.fn()
// #613: the stamp helper resolves with the PERSISTED identity (or null when
// no stamp landed) — the mirror must consume exactly that return value.
const mockMaybeStampRuntimeIdentity = vi.fn().mockResolvedValue(null)

vi.mock('@/lib/ipc/chat', () => ({
  subscribeToChatEvents: (...args: unknown[]) => mockSubscribeToChatEvents(...args),
  sendMessage: vi.fn().mockResolvedValue(undefined),
  chatCancel: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/ipc/conversation', () => ({
  maybeStampRuntimeIdentityFromComplete: (...args: unknown[]) =>
    mockMaybeStampRuntimeIdentity(...args),
  onCompactBoundary: vi.fn().mockResolvedValue(vi.fn()),
  onCompacting: vi.fn().mockResolvedValue(vi.fn()),
  updateConversationProjectId: vi.fn(),
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: vi.fn((value: string) => value),
}))

vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: { register: vi.fn(), remove: vi.fn(), unregister: vi.fn() },
}))

vi.mock('@/lib/ipc/event-buffer', () => ({
  chatEventBuffer: { setCurrentRequest: vi.fn(), setReady: vi.fn(), reset: vi.fn() },
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      setActiveRequest: vi.fn(),
      updateSessionProject: vi.fn(),
    }),
  },
}))

vi.mock('@/stores/commandCenterStore', () => ({
  useCommandCenterStore: {
    getState: () => ({ clearAskUsersForSession: vi.fn() }),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('@/lib/sentry', () => ({
  Sentry: { addBreadcrumb: vi.fn(), captureException: vi.fn() },
}))

vi.mock('@/lib/auth/relink-device', () => ({
  linkDeviceAndMarkLinked: vi.fn(),
}))

import { setupTauriEventSubscription } from '@/lib/sdk/streaming-session/tauri-event-handlers'
import { StreamingSession } from '@/lib/sdk/streaming-session'
import type { StreamingEvent } from '@/machines/streaming/events'

function sendCompleteWithoutRuntimeId(session: StreamingSession, requestId: string): void {
  const actor = (session as unknown as {
    actor: { send: (event: StreamingEvent) => void }
  }).actor
  actor.send({ type: 'SEND', prompt: 'identity transition' })
  actor.send({ type: 'STREAM_START', requestId, messageId: `msg_${requestId}` })
  actor.send({
    type: 'COMPLETE',
    stopReason: 'end_turn',
    sessionId: 'compatibility-conversation-id',
    costUsd: 0,
    tokenCount: 0,
    inputTokens: 0,
    durationMs: 1,
  })
}

describe('StreamingSession neutral runtime identity completion', () => {
  let handlers: Record<string, (event: Record<string, unknown>) => Promise<void>>

  beforeEach(() => {
    vi.clearAllMocks()
    handlers = {}
    Object.defineProperty(window, '__TAURI__', { value: true, configurable: true })
    mockSubscribeToChatEvents.mockImplementation((capturedHandlers) => {
      handlers = capturedHandlers
      return Promise.resolve(vi.fn())
    })
  })

  it('forwards the real runtime ID to XState and omits compatibility identity from turn persistence', async () => {
    const actorSend = vi.fn()
    const saveConversationTurn = vi.fn().mockResolvedValue(undefined)
    setupTauriEventSubscription(
      {
        conversationId: 'conv_compat_1',
        getCurrentRequestId: () => 'req_1',
        setCurrentRequestId: vi.fn(),
        actor: {
          send: actorSend,
          getSnapshot: () => ({ value: 'streaming' }),
        },
        saveConversationTurn,
        setProjectPath: vi.fn(),
      },
      new Set(),
    )

    await handlers.onSessionComplete({
      requestId: 'req_1',
      sessionId: 'conv_compat_1',
      runtimeSessionId: 'pi_runtime_1',
      runtimeKind: 'pi',
      costUsd: 0.01,
      tokenCount: 100,
      inputTokens: 10,
      durationMs: 500,
    })

    expect(actorSend).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'COMPLETE',
        sessionId: 'conv_compat_1',
        runtimeSessionId: 'pi_runtime_1',
      }),
    )
    expect(saveConversationTurn).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ inputTokens: 10 }),
    )
  })

  function setupMirrorContext(setRuntimeIdentity: ReturnType<typeof vi.fn>) {
    setupTauriEventSubscription(
      {
        conversationId: 'conv_mirror_1',
        getCurrentRequestId: () => 'req_1',
        setCurrentRequestId: vi.fn(),
        actor: {
          send: vi.fn(),
          getSnapshot: () => ({ value: 'streaming' }),
        },
        saveConversationTurn: vi.fn().mockResolvedValue(undefined),
        setProjectPath: vi.fn(),
        setRuntimeIdentity,
      },
      new Set(),
    )
  }

  const mirrorCompleteEvent = {
    requestId: 'req_1',
    sessionId: 'conv_mirror_1',
    runtimeSessionId: 'pi_runtime_9',
    runtimeKind: 'pi',
    costUsd: 0.01,
    tokenCount: 10,
    inputTokens: 1,
    durationMs: 5,
  }

  it('#609 FM-B / #613: mirrors the PERSISTED identity the stamp returned into the live session', async () => {
    // Without the mirror the next send still echoes runtimeKind 'unknown'
    // while the DB says 'pi', and the fail-closed gate rejects message 2.
    // #613: the mirror consumes the stamp command's read-back, never the raw
    // event — here the persisted value deliberately differs from the event
    // (sticky-'legacy' row) to prove the DB truth wins.
    const setRuntimeIdentity = vi.fn()
    setupMirrorContext(setRuntimeIdentity)
    mockMaybeStampRuntimeIdentity.mockResolvedValueOnce({
      runtimeKind: 'legacy',
      runtimeSessionId: 'pi_runtime_9',
      legacySdkSessionId: 'sdk_legacy_1',
    })

    await handlers.onSessionComplete(mirrorCompleteEvent)

    expect(setRuntimeIdentity).toHaveBeenCalledWith({
      runtimeKind: 'legacy',
      runtimeSessionId: 'pi_runtime_9',
      legacySdkSessionId: 'sdk_legacy_1',
    })
  })

  it('#613: does NOT mirror when the stamp did not land — memory never advances past the DB', async () => {
    // A failed/skipped stamp (DB locked, no runtimeSessionId on the event)
    // resolves null. Mirroring the raw event here desyncs memory from the DB
    // (concrete 'pi' + id vs authoritative 'unknown' + NULL) and fail-closes
    // every subsequent send — the exact FM-B wedge, reintroduced on the
    // failure path of its own fix.
    const setRuntimeIdentity = vi.fn()
    setupMirrorContext(setRuntimeIdentity)
    mockMaybeStampRuntimeIdentity.mockResolvedValueOnce(null)

    await handlers.onSessionComplete(mirrorCompleteEvent)

    expect(mockMaybeStampRuntimeIdentity).toHaveBeenCalledOnce()
    expect(setRuntimeIdentity).not.toHaveBeenCalled()
  })

  it('#613: does NOT mirror when the stamp helper rejects', async () => {
    const setRuntimeIdentity = vi.fn()
    setupMirrorContext(setRuntimeIdentity)
    mockMaybeStampRuntimeIdentity.mockRejectedValueOnce(new Error('database is locked'))

    await handlers.onSessionComplete(mirrorCompleteEvent)

    expect(setRuntimeIdentity).not.toHaveBeenCalled()
  })

  it('awaits the neutral runtime stamp after the turn save attempt', async () => {
    let resolveSave: (() => void) | undefined
    let resolveStamp: (() => void) | undefined
    const saveConversationTurn = vi.fn(
      () => new Promise<void>((resolve) => {
        resolveSave = resolve
      }),
    )
    mockMaybeStampRuntimeIdentity.mockImplementation(
      () => new Promise<void>((resolve) => {
        resolveStamp = resolve
      }),
    )

    setupTauriEventSubscription(
      {
        conversationId: 'conv_order_1',
        getCurrentRequestId: () => 'req_order_1',
        setCurrentRequestId: vi.fn(),
        actor: {
          send: vi.fn(),
          getSnapshot: () => ({ value: 'streaming' }),
        },
        saveConversationTurn,
        setProjectPath: vi.fn(),
      },
      new Set(),
    )

    const completion = handlers.onSessionComplete({
      requestId: 'req_order_1',
      sessionId: 'conv_order_1',
      runtimeSessionId: 'pi_runtime_order_1',
      runtimeKind: 'pi',
      costUsd: 0.01,
      tokenCount: 100,
      inputTokens: 10,
      durationMs: 500,
    })

    await vi.waitFor(() => expect(saveConversationTurn).toHaveBeenCalledOnce())
    expect(mockMaybeStampRuntimeIdentity).not.toHaveBeenCalled()

    resolveSave?.()
    await vi.waitFor(() => expect(mockMaybeStampRuntimeIdentity).toHaveBeenCalledOnce())

    let completionSettled = false
    void completion.then(() => {
      completionSettled = true
    })
    await Promise.resolve()
    expect(completionSettled).toBe(false)

    resolveStamp?.()
    await completion
    expect(completionSettled).toBe(true)
  })
})

describe('StreamingSession neutral runtime identity synchronization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete (window as Window & { __TAURI__?: unknown }).__TAURI__
  })

  it.each([
    {
      label: 'loaded Pi identity',
      identity: {
        runtimeSessionId: 'pi-loaded-runtime',
        runtimeKind: 'pi' as const,
        legacySdkSessionId: null,
      },
    },
    {
      label: 'old sdkSessionId fallback',
      identity: {
        runtimeSessionId: 'legacy-sdk-fallback',
        runtimeKind: 'legacy' as const,
        legacySdkSessionId: 'legacy-sdk-fallback',
      },
    },
  ])('routes $label into the real actor and preserves it across an omitted-ID COMPLETE', ({ identity }) => {
    const session = new StreamingSession('session-load', 'conversation-load')

    session.setRuntimeIdentity(identity)

    expect(session.getRuntimeSessionId()).toBe(identity.runtimeSessionId)
    expect(session.getSnapshot().context.runtimeSessionId).toBe(identity.runtimeSessionId)

    sendCompleteWithoutRuntimeId(session, `request-${identity.runtimeKind}`)

    expect(session.getRuntimeSessionId()).toBe(identity.runtimeSessionId)
    expect(session.getSnapshot().context.runtimeSessionId).toBe(identity.runtimeSessionId)
    session.destroy()
  })

  it('#613: the runtime-reset API no longer exists — nothing may null the identity outside teardown', () => {
    // #609/#613 invariant: a project switch preserves the entire runtime
    // identity; the old resetSdkSession() (null runtimeSessionId → fresh
    // engine session) desynced memory from the DB and fail-closed the next
    // send. The capability was removed outright, not just orphaned.
    const session = new StreamingSession('session-reset', 'conversation-reset')
    session.setRuntimeIdentity({
      runtimeSessionId: 'pi-survives',
      runtimeKind: 'pi',
      legacySdkSessionId: null,
    })

    expect(
      (session as unknown as Record<string, unknown>).resetSdkSession,
    ).toBeUndefined()
    expect(session.getRuntimeSessionId()).toBe('pi-survives')
    session.destroy()
  })
})
