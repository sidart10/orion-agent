/**
 * StreamingSession - Dequeue Integration Tests
 * Phase 4: Message Queue TDD
 *
 * Tests that StreamingSession detects dequeued messages from the XState machine
 * and triggers the full IPC pipeline via sendDequeued().
 *
 * Test IDs: INT-MQ-006 through INT-MQ-011
 *
 * These tests use the REAL XState streaming machine (not mocked) to verify
 * actual state transitions and subscription behavior. Only IPC is mocked.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks - IPC layer only (machine is real)
// =============================================================================

const mockInvoke = vi.fn().mockResolvedValue(undefined)
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

const mockSendMessage = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/ipc/chat', () => ({
  chatCancel: vi.fn().mockResolvedValue(undefined),
  sendMessage: (...args: unknown[]) => mockSendMessage(...args),
  subscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
}))

const mockRegistryRegister = vi.fn()
const mockRegistryUnregister = vi.fn()
vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: {
    register: (...args: unknown[]) => mockRegistryRegister(...args),
    unregister: (...args: unknown[]) => mockRegistryUnregister(...args),
    cleanup: vi.fn(),
  },
}))

const mockSetCurrentRequest = vi.fn()
const mockSetReady = vi.fn()
vi.mock('@/lib/ipc/event-buffer', () => ({
  chatEventBuffer: {
    setCurrentRequest: (...args: unknown[]) => mockSetCurrentRequest(...args),
    setReady: (...args: unknown[]) => mockSetReady(...args),
    unregisterSession: vi.fn(),
    registerSession: vi.fn(),
    reset: vi.fn(),
  },
}))

const mockSetActiveRequest = vi.fn()
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      setActiveRequest: (...args: unknown[]) => mockSetActiveRequest(...args),
    }),
  },
}))

vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  updateSdkSessionId: vi.fn(),
  updateConversationTitle: vi.fn(),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
}))

vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: vi.fn(),
  sendPreferenceResponse: vi.fn(),
}))

vi.mock('@/lib/ipc/permission', () => ({
  respondToPermission: vi.fn(),
  saveToolMemory: vi.fn(),
}))

vi.mock('@/lib/ipc/question', () => ({
  respondToQuestion: vi.fn(),
  respondToQuestionBatch: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// =============================================================================
// Import AFTER mocks
// =============================================================================

import { StreamingSession } from '@/lib/sdk/streaming-session'
import { saveConversationTurn as mockSaveTurn } from '@/lib/ipc/conversation'

// =============================================================================
// Helpers
// =============================================================================

function createSession(): StreamingSession {
  return new StreamingSession('test-session', 'test-conversation')
}

/**
 * Simulate what onSessionComplete does in production:
 * 1. Clear currentRequestId (tauri-event-handlers.ts:119)
 * 2. Send COMPLETE to actor (tauri-event-handlers.ts:122-129)
 *
 * Tests that skip this and send COMPLETE directly to the actor will
 * leave currentRequestId stale, causing sendDequeued()'s guard to abort.
 */
function simulateSessionComplete(session: StreamingSession, sessionId = 'ses_1'): void {
  ;(session as any).currentRequestId = null
  const actor = (session as any).actor
  actor.send({
    type: 'COMPLETE',
    stopReason: 'end_turn',
    sessionId,
    costUsd: 0.01,
    tokenCount: 100,
    durationMs: 500,
  })
}

/**
 * Drive a session through: idle → sending → streaming → complete-with-queue
 * This triggers dequeue, which should call sendDequeued()
 */
async function driveToDequeue(session: StreamingSession): Promise<void> {
  // Send first message (idle → sending)
  await session.send('First message')

  // Get actor to drive transitions
  const actor = (session as any).actor

  // Stream start (sending → streaming)
  actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

  // Queue a message during streaming
  actor.send({ type: 'SEND', prompt: 'Queued message' })

  // Clear mock call history so we can check sendDequeued calls cleanly
  mockSendMessage.mockClear()
  mockRegistryRegister.mockClear()
  mockSetCurrentRequest.mockClear()
  mockSetReady.mockClear()
  mockSetActiveRequest.mockClear()

  // Complete — simulate onSessionComplete (clears currentRequestId first)
  simulateSessionComplete(session)

  // Allow the queueMicrotask in the subscription to fire
  await new Promise((resolve) => setTimeout(resolve, 50))
}

// =============================================================================
// Tests
// =============================================================================

describe('StreamingSession - Dequeue Integration', () => {
  let session: StreamingSession

  beforeEach(() => {
    vi.clearAllMocks()
    mockSendMessage.mockResolvedValue(undefined)
  })

  afterEach(() => {
    try {
      session?.destroy()
    } catch {
      // ignore
    }
  })

  it('INT-MQ-006: sendDequeued() calls full IPC pipeline', async () => {
    session = createSession()
    await driveToDequeue(session)

    // sendMessage should have been called with the dequeued content
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith(
      'test-conversation',
      expect.any(String), // requestId (UUID)
      'Queued message',
      expect.objectContaining({
        maxThinkingTokens: 10000,
      }),
    )

    // Request registry should register the new request
    expect(mockRegistryRegister).toHaveBeenCalledTimes(1)

    // Event buffer should be configured
    expect(mockSetCurrentRequest).toHaveBeenCalledTimes(1)
    expect(mockSetReady).toHaveBeenCalledTimes(1)

    // Active request flag should be set
    expect(mockSetActiveRequest).toHaveBeenCalledWith('test-conversation', true)
  })

  it('INT-MQ-007: dequeue IPC failure sends ERROR event, preserves queue', async () => {
    session = createSession()
    const actor = (session as any).actor

    // Send first message
    await session.send('First message')

    // Stream start
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    // Queue TWO messages
    actor.send({ type: 'SEND', prompt: 'Q1' })
    actor.send({ type: 'SEND', prompt: 'Q2' })

    // Make sendMessage fail for the dequeued message
    mockSendMessage.mockClear()
    mockSendMessage.mockRejectedValueOnce(new Error('Network failure'))

    // Complete — simulate onSessionComplete, then dequeues Q1, sendDequeued fails
    simulateSessionComplete(session)

    await new Promise((resolve) => setTimeout(resolve, 50))

    // Machine should be in error state
    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('error')

    // Phase 3 Bug Fix: Queue is PRESERVED on ERROR (not cleared)
    // Q1 was requeued to front, Q2 still in queue
    expect(snapshot.context.pendingMessages).toHaveLength(2)
    expect(snapshot.context.queuePreservedOnError).toBe(true)
  })

  it('INT-MQ-007b: retry after a dequeued turn fails re-sends the dequeued message', async () => {
    session = createSession()
    await driveToDequeue(session) // 'First message' answered, 'Queued message' now in flight
    const actor = (session as any).actor
    const dequeuedId = (session as any).pendingUserMessage?.id

    // The dequeued turn fails once its request ends.
    ;(session as any).currentRequestId = null
    actor.send({ type: 'ERROR', error: new Error('403 Request not allowed') })
    expect(actor.getSnapshot().matches('error')).toBe(true)
    mockSendMessage.mockClear()

    await session.retry()

    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage.mock.calls[0][2]).toBe('Queued message')
    expect((session as any).pendingUserMessage?.id).toBe(dequeuedId)
  })

  it('INT-MQ-007c: retry after the dequeue IPC send fails runs the queued message once, not twice', async () => {
    session = createSession()
    await session.send('First message')
    const actor = (session as any).actor
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'SEND', prompt: 'Queued message' })

    // The dequeued send's IPC call rejects (sidecar down): the message goes back on the queue.
    mockSendMessage.mockClear()
    mockSendMessage.mockRejectedValueOnce(new Error('sidecar unavailable'))
    simulateSessionComplete(session)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(actor.getSnapshot().matches('error')).toBe(true)
    expect(actor.getSnapshot().context.pendingMessages.map((m: any) => m.content)).toEqual([
      'Queued message',
    ])

    // Retry re-sends the queued message and takes its copy off the queue.
    mockSendMessage.mockClear()
    await session.retry()
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage.mock.calls[0][2]).toBe('Queued message')
    expect(actor.getSnapshot().context.pendingMessages).toHaveLength(0)

    // The retried turn completes; nothing is left to dequeue, so it is not sent again.
    actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
    simulateSessionComplete(session)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
  })

  it('INT-MQ-008: _dequeuedContent is cleared after sendDequeued fires', async () => {
    session = createSession()
    await driveToDequeue(session)

    const actor = (session as any).actor
    const snapshot = actor.getSnapshot()

    // After sendDequeued fires, _dequeuedContent should be null
    expect(snapshot.context._dequeuedContent).toBeNull()
  })

  it('INT-MQ-009: subscription detects _dequeuedContent when state is sending', async () => {
    session = createSession()

    // Spy on whether sendMessage gets called (proxy for sendDequeued)
    await driveToDequeue(session)

    // If sendMessage was called, the subscription detected the dequeue
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
  })

  it('INT-MQ-010: subscription does NOT trigger sendDequeued when _dequeuedContent is null', async () => {
    session = createSession()

    // Normal send (no queue involved)
    await session.send('Normal message')

    const callCount = mockSendMessage.mock.calls.length

    // Stream and complete WITHOUT queuing
    const actor = (session as any).actor
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    mockSendMessage.mockClear()

    // Simulate onSessionComplete (clears currentRequestId first)
    simulateSessionComplete(session)

    await new Promise((resolve) => setTimeout(resolve, 50))

    // sendMessage should NOT be called again (no dequeue)
    expect(mockSendMessage).not.toHaveBeenCalled()
  })

  it('INT-MQ-011: sendDequeued does NOT call actor.send SEND (machine already transitioned)', async () => {
    session = createSession()
    const actor = (session as any).actor
    const originalSend = actor.send.bind(actor)
    const sendCalls: Array<{ type: string }> = []

    // Spy on actor.send to capture all events after we set up
    await session.send('First message')
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'SEND', prompt: 'Queued message' })

    // Now patch to record
    const patchedSend = vi.fn((event: any) => {
      sendCalls.push(event)
      return originalSend(event)
    })
    actor.send = patchedSend

    mockSendMessage.mockClear()

    // Simulate onSessionComplete: clear currentRequestId before COMPLETE
    ;(session as any).currentRequestId = null

    // Complete — triggers dequeue
    patchedSend({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_1',
      costUsd: 0.01,
      tokenCount: 100,
      durationMs: 500,
    })

    await new Promise((resolve) => setTimeout(resolve, 50))

    // Verify no SEND event was dispatched by sendDequeued
    const sendEvents = sendCalls.filter((e) => e.type === 'SEND')
    expect(sendEvents).toHaveLength(0)
  })

  it('INT-MQ-012: restored session auto-dequeues messages after restore()', async () => {
    // 1. Create a session and drive it to streaming with a queued message
    session = createSession()
    const actor = (session as any).actor

    // Send first message (idle -> sending)
    await session.send('First message')

    // Stream start (sending -> streaming)
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    // Queue a message during streaming
    actor.send({ type: 'SEND', prompt: 'Queued after restore' })

    // 2. Serialize the session (it has pendingMessages in its context)
    const serialized = await session.serialize()
    session.destroy()

    // 3. Restore the session from serialized state
    const restored = StreamingSession.restore(serialized)
    session = restored // assign for cleanup in afterEach

    const restoredActor = (restored as any).actor

    // Clear mocks to isolate restore dequeue behavior
    mockSendMessage.mockClear()
    mockRegistryRegister.mockClear()
    mockSetCurrentRequest.mockClear()
    mockSetReady.mockClear()
    mockSetActiveRequest.mockClear()

    // 4. Simulate onSessionComplete: clear currentRequestId, then COMPLETE
    ;(restored as any).currentRequestId = null
    restoredActor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_1',
      costUsd: 0.01,
      tokenCount: 100,
      durationMs: 500,
    })

    // Allow the queueMicrotask in the subscription to fire
    await new Promise((resolve) => setTimeout(resolve, 50))

    // 5. Verify sendDequeued was called — this proves the dequeue subscription was wired
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.any(String), // conversationId
      expect.any(String), // requestId (UUID)
      'Queued after restore',
      expect.objectContaining({
        maxThinkingTokens: 10000,
      }),
    )

    // Request registry and event buffer should also be wired
    expect(mockRegistryRegister).toHaveBeenCalledTimes(1)
    expect(mockSetCurrentRequest).toHaveBeenCalledTimes(1)
    expect(mockSetReady).toHaveBeenCalledTimes(1)
  })

  it('INT-MQ-013: sendDequeued passes contentBlocks through IPC when present', async () => {
    session = createSession()
    const actor = (session as any).actor

    // Send first message (idle -> sending)
    await session.send('First message')

    // Stream start (sending -> streaming)
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    // Queue a message WITH contentBlocks during streaming
    const blocks = [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'abc123' } }]
    actor.send({ type: 'SEND', prompt: 'With attachment', contentBlocks: blocks })

    // Clear mock call history
    mockSendMessage.mockClear()

    // Simulate onSessionComplete: clear currentRequestId, then COMPLETE
    simulateSessionComplete(session)

    await new Promise((resolve) => setTimeout(resolve, 50))

    // sendMessage should have been called with contentBlocks in options
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith(
      'test-conversation',
      expect.any(String),
      'With attachment',
      expect.objectContaining({
        contentBlocks: blocks,
      }),
    )
  })

  it('INT-MQ-014: sendDequeued omits contentBlocks when none attached', async () => {
    session = createSession()
    await driveToDequeue(session)

    // driveToDequeue queues a message WITHOUT contentBlocks
    // sendMessage should NOT have contentBlocks in options
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    const callArgs = mockSendMessage.mock.calls[0]
    const options = callArgs[3]
    expect(options.contentBlocks).toBeUndefined()
  })

  it('INT-MQ-015: clears currentRequestId on IPC failure to prevent permanent hang', async () => {
    session = createSession()
    const actor = (session as any).actor

    // Send first message (idle -> sending)
    await session.send('First message')

    // Stream start (sending -> streaming)
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    // Queue a message during streaming
    actor.send({ type: 'SEND', prompt: 'Queued message' })

    // Make sendDequeued's IPC call fail
    mockSendMessage.mockClear()
    mockSetActiveRequest.mockClear()
    mockSendMessage.mockRejectedValueOnce(new Error('IPC failure'))

    // Complete — simulate onSessionComplete, which clears currentRequestId
    // then sends COMPLETE. The subscription detects _dequeuedContent,
    // fires sendDequeued via queueMicrotask, which then fails.
    simulateSessionComplete(session)

    // Allow the queueMicrotask + rejection to propagate
    await new Promise((resolve) => setTimeout(resolve, 50))

    // 1. currentRequestId must be null — the bug was it stayed non-null
    expect((session as any).currentRequestId).toBeNull()

    // 2. setActiveRequest(convId, false) must have been called
    expect(mockSetActiveRequest).toHaveBeenCalledWith('test-conversation', false)

    // 3. REQUEUE_FAILED_MESSAGE and ERROR events must have been sent
    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('error')
    // Queue is preserved on error (same invariant as INT-MQ-007)
    expect(snapshot.context.queuePreservedOnError).toBe(true)

    // 4. Subsequent send() must NOT be permanently blocked.
    //    If currentRequestId were still non-null, send() would hit the guard
    //    and return a 'queued_...' id without actually sending.
    mockSendMessage.mockResolvedValue(undefined)
    const nextId = await session.send('Follow-up message')
    // nextId is a real UUID (not prefixed with 'queued_') → IPC was called
    expect(nextId).not.toMatch(/^queued_/)
    expect(mockSendMessage).toHaveBeenCalledTimes(2) // failure + follow-up
  })
})

// =============================================================================
// Retry after a MID-STREAM failure (real machine): the failed partial answer
// must not survive into the retried turn — neither on screen nor in the DB.
// =============================================================================

describe('StreamingSession retry after a mid-stream error', () => {
  let session: StreamingSession

  beforeEach(() => {
    vi.clearAllMocks()
    mockSendMessage.mockResolvedValue(undefined)
  })

  afterEach(() => {
    try {
      session?.destroy()
    } catch {
      // ignore
    }
  })

  it('INT-RETRY-001: retried turn has one clean assistant message and persists only the retried answer', async () => {
    session = createSession()
    const actor = (session as any).actor
    const saveTurn = vi.mocked(mockSaveTurn)

    // Attempt 1: partial text + a tool, then the stream errors.
    await session.send('Summarize the report')
    const userId = (session as any).pendingUserMessage?.id
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_failed' })
    actor.send({ type: 'CHUNK', text: 'Partial answer from the failed attempt' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_failed', name: 'Read', input: { path: 'a.md' } })
    // An intermediate save persists the partial turn under the failed id.
    await (session as any).performIntermediateSave('tool_complete')
    expect(saveTurn).toHaveBeenCalledTimes(1)
    expect((saveTurn.mock.calls[0][0] as any).assistantMessage.id).toBe('msg_failed')

    ;(session as any).currentRequestId = null
    actor.send({ type: 'ERROR', error: new Error('stream dropped') })
    expect(actor.getSnapshot().matches('error')).toBe(true)

    // Retry → new stream → complete.
    mockSendMessage.mockClear()
    saveTurn.mockClear()
    await session.retry()
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_retry' })
    actor.send({ type: 'CHUNK', text: 'Retried answer' })
    simulateSessionComplete(session)
    expect(actor.getSnapshot().matches('complete')).toBe(true)

    const { messages, toolUses, activityStream } = actor.getSnapshot().context
    // One user bubble (same id), exactly one assistant bubble.
    const users = messages.filter((m: any) => m.role === 'user')
    expect(users.map((m: any) => m.content)).toEqual(['Summarize the report'])
    const assistants = messages.filter((m: any) => m.role === 'assistant')
    expect(assistants).toHaveLength(1)
    const answer = assistants[0]
    expect(answer.content).toBe('Retried answer')
    expect(answer.isStreaming).toBe(false)
    // The retried answer takes over the failed attempt's id, so its save
    // overwrites (INSERT OR REPLACE) the partial row the intermediate save wrote.
    expect(answer.id).toBe('msg_failed')
    // No errored tool / partial text from attempt 1 anywhere in turn state.
    expect(toolUses).toEqual([])
    expect(JSON.stringify(activityStream)).not.toContain('failed attempt')
    expect(JSON.stringify(answer.activityStream ?? [])).not.toContain('failed attempt')
    expect(JSON.stringify(answer.activityStream ?? [])).not.toContain('tool_failed')

    // What finalizeMessage hands to persistence is clean.
    await (session as any).saveConversationTurn()
    expect(saveTurn).toHaveBeenCalledTimes(1)
    const saved = saveTurn.mock.calls[0][0] as any
    expect(saved.userMessage.id).toBe(userId)
    expect(saved.assistantMessage.id).toBe('msg_failed')
    expect(saved.assistantMessage.content).toBe('Retried answer')
    expect(saved.assistantMessage.toolCalls ?? '[]').not.toContain('tool_failed')
    expect(saved.assistantMessage.activityStream ?? '').not.toContain('failed attempt')
    expect(saved.assistantMessage.activityStream ?? '').not.toContain('tool_failed')
  })
})
