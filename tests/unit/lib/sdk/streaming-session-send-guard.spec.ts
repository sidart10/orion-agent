/**
 * StreamingSession - Send Guard Tests
 * PLAN-chat-persistence-send-guard Phase 4
 *
 * Tests that send() gates on currentRequestId to prevent:
 * - Overwriting in-flight request tracking
 * - Double-sending via IPC
 * - Data loss from pendingUserMessage clobbering
 *
 * Uses the REAL XState streaming machine (not mocked) to verify
 * actual state transitions. Only IPC layer is mocked.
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

// =============================================================================
// Helpers
// =============================================================================

function createSession(): StreamingSession {
  return new StreamingSession('test-session', 'test-conversation')
}

/** Drive session to streaming state: idle → sending → streaming */
async function driveToStreaming(session: StreamingSession): Promise<void> {
  await session.send('First message')
  const actor = (session as any).actor
  actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
}

/**
 * Simulate what onSessionComplete does in production:
 * 1. Clear currentRequestId (tauri-event-handlers.ts:119)
 * 2. Clear active request (tauri-event-handlers.ts:121)
 * 3. Send COMPLETE to actor (tauri-event-handlers.ts:122-129)
 *
 * Tests that skip this and send COMPLETE directly to the actor will
 * leave currentRequestId stale, causing sendDequeued() to abort.
 */
function simulateSessionComplete(session: StreamingSession, sessionId = 'ses_1'): void {
  ;(session as any).currentRequestId = null
  mockSetActiveRequest('test-conversation', false)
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

/** Drive session through complete cycle: idle → sending → streaming → complete */
async function driveToComplete(session: StreamingSession): Promise<void> {
  await driveToStreaming(session)
  simulateSessionComplete(session)
  // Allow microtasks and saveConversationTurn to settle
  await new Promise((resolve) => setTimeout(resolve, 50))
}

// =============================================================================
// Tests
// =============================================================================

describe('StreamingSession - Send Guard', () => {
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

  // =========================================================================
  // GUARD-001: send() during idle sends directly
  // =========================================================================
  it('GUARD-001: send() during idle/complete sends directly (currentRequestId becomes non-null)', async () => {
    session = createSession()
    const requestId = await session.send('Hello')

    // Should return a real UUID (not queued_*)
    expect(requestId).not.toMatch(/^queued_/)
    // sendMessage IPC should have been called
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith(
      'test-conversation',
      requestId,
      'Hello',
      expect.any(Object),
    )
    // currentRequestId should be set
    expect((session as any).currentRequestId).toBe(requestId)
  })

  // =========================================================================
  // GUARD-002: send() during active request enqueues
  // =========================================================================
  it('GUARD-002: send() during active request enqueues in XState (currentRequestId unchanged)', async () => {
    session = createSession()
    await driveToStreaming(session)

    const originalRequestId = (session as any).currentRequestId
    mockSendMessage.mockClear()

    // Send during streaming — should enqueue, not direct send
    const queuedId = await session.send('Follow-up message')

    // currentRequestId should NOT have changed
    expect((session as any).currentRequestId).toBe(originalRequestId)

    // Verify message is in the queue
    const snapshot = (session as any).actor.getSnapshot()
    expect(snapshot.context.pendingMessages).toHaveLength(1)
    expect(snapshot.context.pendingMessages[0].content).toBe('Follow-up message')

    // Return value should be queued_*
    expect(queuedId).toMatch(/^queued_/)
  })

  // =========================================================================
  // GUARD-003: send() during active request returns queued_* prefixed ID
  // =========================================================================
  it('GUARD-003: send() during active request returns queued_* prefixed ID', async () => {
    session = createSession()
    await driveToStreaming(session)

    const result = await session.send('Queued')
    expect(result).toMatch(/^queued_[0-9a-f-]+$/)
  })

  // =========================================================================
  // GUARD-004: send() during active request does NOT call sendMessage IPC
  // =========================================================================
  it('GUARD-004: send() during active request does NOT call sendMessage IPC', async () => {
    session = createSession()
    await driveToStreaming(session)
    mockSendMessage.mockClear()

    await session.send('Should not IPC')

    expect(mockSendMessage).not.toHaveBeenCalled()
  })

  // =========================================================================
  // GUARD-005: send() during active request does NOT overwrite pendingUserMessage
  // =========================================================================
  it('GUARD-005: send() during active request does NOT overwrite pendingUserMessage', async () => {
    session = createSession()
    await driveToStreaming(session)

    const originalPending = (session as any).pendingUserMessage
    expect(originalPending.content).toBe('First message')

    await session.send('Should not clobber')

    // pendingUserMessage should still be the original
    expect((session as any).pendingUserMessage).toBe(originalPending)
    expect((session as any).pendingUserMessage.content).toBe('First message')
  })

  // =========================================================================
  // GUARD-006: Full sequence — send A, queue B, complete A, B dequeues, complete B
  // =========================================================================
  it('GUARD-006: full sequence: send A, send B during streaming, complete A, B auto-dequeues, complete B', async () => {
    session = createSession()
    const actor = (session as any).actor

    // Send A (direct)
    await session.send('Message A')
    actor.send({ type: 'STREAM_START', requestId: 'req_A', messageId: 'msg_A' })

    // Send B during streaming (should enqueue)
    const bId = await session.send('Message B')
    expect(bId).toMatch(/^queued_/)

    // Verify A is still the active request
    const reqA = (session as any).currentRequestId
    expect(reqA).not.toMatch(/^queued_/)

    mockSendMessage.mockClear()

    // Complete A — simulate onSessionComplete (clears currentRequestId, then COMPLETE)
    simulateSessionComplete(session, 'ses_1')

    // Allow microtask for sendDequeued
    await new Promise((resolve) => setTimeout(resolve, 50))

    // sendDequeued should have fired, sending Message B
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith(
      'test-conversation',
      expect.any(String),
      'Message B',
      expect.any(Object),
    )

    // currentRequestId should be a new UUID (not the old one)
    const reqB = (session as any).currentRequestId
    expect(reqB).not.toBe(reqA)
    expect(reqB).not.toBeNull()
  })

  // =========================================================================
  // GUARD-007: Triple queue — A, B, C all persist in order
  // =========================================================================
  it('GUARD-007: full sequence: send A, send B, send C (triple queue), all persist in order', async () => {
    session = createSession()
    const actor = (session as any).actor

    // Send A (direct)
    await session.send('A')
    actor.send({ type: 'STREAM_START', requestId: 'req_A', messageId: 'msg_A' })

    // Queue B and C during streaming
    await session.send('B')
    await session.send('C')

    // Verify queue has B and C in order
    let snapshot = actor.getSnapshot()
    expect(snapshot.context.pendingMessages).toHaveLength(2)
    expect(snapshot.context.pendingMessages[0].content).toBe('B')
    expect(snapshot.context.pendingMessages[1].content).toBe('C')

    mockSendMessage.mockClear()

    // Complete A — simulate onSessionComplete
    simulateSessionComplete(session, 'ses_1')
    await new Promise((resolve) => setTimeout(resolve, 50))

    // B should have been sent via IPC
    expect(mockSendMessage).toHaveBeenCalledWith(
      'test-conversation',
      expect.any(String),
      'B',
      expect.any(Object),
    )

    // C should still be queued
    snapshot = actor.getSnapshot()
    expect(snapshot.context.pendingMessages).toHaveLength(1)
    expect(snapshot.context.pendingMessages[0].content).toBe('C')

    // Drive B through streaming → complete → dequeues C
    mockSendMessage.mockClear()
    actor.send({ type: 'STREAM_START', requestId: 'req_B', messageId: 'msg_B' })
    simulateSessionComplete(session, 'ses_2')
    await new Promise((resolve) => setTimeout(resolve, 50))

    // C should have been sent
    expect(mockSendMessage).toHaveBeenCalledWith(
      'test-conversation',
      expect.any(String),
      'C',
      expect.any(Object),
    )

    // Queue should be empty
    snapshot = actor.getSnapshot()
    expect(snapshot.context.pendingMessages).toHaveLength(0)
  })

  // =========================================================================
  // GUARD-008: send() after cancel sends directly
  // =========================================================================
  it('GUARD-008: send() after cancel() sends directly (currentRequestId is null after cancel)', async () => {
    session = createSession()
    await driveToStreaming(session)

    // Cancel clears currentRequestId
    await session.cancel()
    expect((session as any).currentRequestId).toBeNull()

    mockSendMessage.mockClear()

    // New send should go through direct path
    const requestId = await session.send('After cancel')
    expect(requestId).not.toMatch(/^queued_/)
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
  })

  // =========================================================================
  // GUARD-009: send() after error sends directly
  // =========================================================================
  it('GUARD-009: send() after error sends directly (currentRequestId is null after error)', async () => {
    session = createSession()
    await driveToStreaming(session)

    // Simulate error — drive machine to error state
    const actor = (session as any).actor
    actor.send({ type: 'ERROR', error: new Error('Something broke') })

    // The onError tauri handler clears currentRequestId,
    // but since we're simulating via machine directly, clear it manually
    // (in real flow, tauri-event-handlers.ts:157 does this)
    ;(session as any).currentRequestId = null

    mockSendMessage.mockClear()

    // New send should go through direct path
    const requestId = await session.send('After error')
    expect(requestId).not.toMatch(/^queued_/)
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
  })

  // =========================================================================
  // GUARD-010: send() after IPC failure sends directly (PRE-MORTEM TIGER-1)
  // =========================================================================
  it('GUARD-010: send() after IPC failure sends directly (currentRequestId cleared in catch)', async () => {
    session = createSession()

    // Make first sendMessage fail
    mockSendMessage.mockRejectedValueOnce(new Error('IPC timeout'))

    try {
      await session.send('Will fail')
    } catch {
      // Expected — send() rethrows
    }

    // currentRequestId MUST be null (the pre-mortem fix)
    expect((session as any).currentRequestId).toBeNull()

    // Machine should be in error state
    const actor = (session as any).actor
    expect(actor.getSnapshot().value).toBe('error')

    mockSendMessage.mockClear()
    mockSendMessage.mockResolvedValue(undefined)

    // Next send should go through direct path, NOT enqueue
    const requestId = await session.send('Recovery message')
    expect(requestId).not.toMatch(/^queued_/)
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith(
      'test-conversation',
      requestId,
      'Recovery message',
      expect.any(Object),
    )
  })

  // =========================================================================
  // GUARD-011: sendDequeued() aborts if currentRequestId is non-null (PRE-MORTEM TIGER-2)
  // =========================================================================
  it('GUARD-011: sendDequeued() aborts and requeues if currentRequestId is non-null (microtask race)', async () => {
    session = createSession()
    const actor = (session as any).actor

    // Send first message, drive to streaming
    await session.send('A')
    actor.send({ type: 'STREAM_START', requestId: 'req_A', messageId: 'msg_A' })

    // Queue a message
    actor.send({ type: 'SEND', prompt: 'Queued' })

    // Complete A — this triggers dequeue via microtask
    // But BEFORE the microtask fires, simulate a racing send()
    // by manually setting currentRequestId
    mockSendMessage.mockClear()

    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_1',
      costUsd: 0.01,
      tokenCount: 100,
      durationMs: 500,
    })

    // Immediately set a fake currentRequestId to simulate the race
    // (in real life, send() would do this between onSessionComplete and the microtask)
    ;(session as any).currentRequestId = 'racing-request'

    // Let microtask fire
    await new Promise((resolve) => setTimeout(resolve, 50))

    // sendDequeued should NOT have called sendMessage (aborted due to guard)
    // The only sendMessage call would be from sendDequeued — which should have been blocked
    expect(mockSendMessage).not.toHaveBeenCalled()

    // The message should be requeued (REQUEUE_FAILED_MESSAGE)
    const snapshot = actor.getSnapshot()
    const queuedContents = snapshot.context.pendingMessages.map(
      (m: { content: string }) => m.content
    )
    expect(queuedContents).toContain('Queued')
  })
})
