/**
 * Message Queue IPC Integration Tests
 * Test IDs: INT-MQ-001, INT-MQ-006, INT-MQ-007, INT-MQ-008
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// vi.mock factories are hoisted above variable declarations.
// Use vi.hoisted() to define mocks that are available in factory functions.
const {
  mockSendMessage,
  mockChatCancel,
  mockSubscribeToChatEvents,
  mockRegister,
  mockUnregister,
  mockSetCurrentRequest,
  mockSetReady,
  mockBufferReset,
  mockSetActiveRequest,
} = vi.hoisted(() => ({
  mockSendMessage: vi.fn().mockResolvedValue(undefined),
  mockChatCancel: vi.fn(),
  mockSubscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
  mockRegister: vi.fn(),
  mockUnregister: vi.fn(),
  mockSetCurrentRequest: vi.fn(),
  mockSetReady: vi.fn(),
  mockBufferReset: vi.fn(),
  mockSetActiveRequest: vi.fn(),
}))

const mockUUIDs = ['uuid-1', 'uuid-2', 'uuid-3', 'uuid-4', 'uuid-5']
let uuidIndex = 0
vi.stubGlobal('crypto', { randomUUID: () => mockUUIDs[uuidIndex++ % mockUUIDs.length] })

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }))
vi.mock('@/lib/ipc/chat', () => ({
  sendMessage: (...args: unknown[]) => mockSendMessage(...args),
  chatCancel: (...args: unknown[]) => mockChatCancel(...args),
  subscribeToChatEvents: (...args: unknown[]) => mockSubscribeToChatEvents(...args),
}))
vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
  updateSdkSessionId: vi.fn(),
  updateConversationTitle: vi.fn(),
}))
vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: { register: mockRegister, unregister: mockUnregister, set: vi.fn() },
}))
vi.mock('@/lib/ipc/event-buffer', () => ({
  chatEventBuffer: { setCurrentRequest: mockSetCurrentRequest, setReady: mockSetReady, reset: mockBufferReset },
}))
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: { getState: () => ({ setActiveRequest: mockSetActiveRequest }) },
}))
vi.mock('@/lib/ipc/preferences', () => ({ getPreference: vi.fn(), sendPreferenceResponse: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

import { StreamingSession } from '@/lib/sdk/streaming-session'

// =============================================================================
// Helpers
// =============================================================================

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getActor(session: StreamingSession): any { return (session as any).actor }
function getState(session: StreamingSession): string { return session.getSnapshot().value as string }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getContext(session: StreamingSession): any { return session.getSnapshot().context }

const COMPLETE_EVENT = { type: "COMPLETE" as const, stopReason: 'end_turn', sessionId: 'ses_1', costUsd: 0.01, tokenCount: 100, durationMs: 500 }

/**
 * Simulate the full onSessionComplete flow from tauri-event-handlers.ts.
 * In production, the Tauri event handler clears currentRequestId BEFORE sending
 * COMPLETE to the actor. Tests that bypass Tauri events must do the same, or
 * the sendDequeued guard (currentRequestId !== null) aborts the dequeue.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function simulateComplete(session: StreamingSession): void {
  ;(session as any).currentRequestId = null
  getActor(session).send(COMPLETE_EVENT)
}

async function sendAndStartStream(session: StreamingSession, content = 'First message') {
  await session.send(content)
  getActor(session).send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
}

function flushMicrotasks(): Promise<void> { return new Promise((resolve) => setTimeout(resolve, 10)) }

// =============================================================================
// Tests
// =============================================================================

describe('Message Queue IPC Integration', () => {
  let session: StreamingSession

  beforeEach(() => { vi.clearAllMocks(); uuidIndex = 0; session = new StreamingSession('test-session', 'test-conv') })
  afterEach(() => { session.destroy() })

  it('INT-MQ-001: Full flow - queue during streaming, dequeue on complete', async () => {
    await session.send('First message')
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(getState(session)).toBe('sending')
    getActor(session).send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    expect(getState(session)).toBe('streaming')
    getActor(session).send({ type: 'SEND', prompt: 'Queued message' })
    expect(getContext(session).pendingMessages).toHaveLength(1)
    expect(getContext(session).pendingMessages[0].content).toBe('Queued message')
    simulateComplete(session)
    expect(getState(session)).toBe('sending')
    await flushMicrotasks()
    expect(mockSendMessage).toHaveBeenCalledTimes(2)
    const secondCall = mockSendMessage.mock.calls[1]
    expect(secondCall[0]).toBe('test-conv')
    expect(typeof secondCall[1]).toBe('string')
    expect(secondCall[2]).toBe('Queued message')
  })

  it('INT-MQ-006: sendDequeued calls full IPC pipeline', async () => {
    await sendAndStartStream(session)
    expect(getState(session)).toBe('streaming')
    getActor(session).send({ type: 'SEND', prompt: 'Pipeline test message' })
    expect(getContext(session).pendingMessages).toHaveLength(1)
    mockSendMessage.mockClear(); mockRegister.mockClear(); mockSetCurrentRequest.mockClear(); mockSetReady.mockClear(); mockSetActiveRequest.mockClear()
    simulateComplete(session)
    await flushMicrotasks()
    expect(mockRegister).toHaveBeenCalledWith(expect.any(String), 'test-conv')
    expect(mockSetCurrentRequest).toHaveBeenCalledWith(expect.any(String), 'test-session')
    expect(mockSetReady).toHaveBeenCalled()
    expect(mockSetActiveRequest).toHaveBeenCalledWith('test-conv', true)
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith('test-conv', expect.any(String), 'Pipeline test message', expect.objectContaining({ maxThinkingTokens: 10000 }))
  })

  it('INT-MQ-007: Dequeue IPC failure sends ERROR event, preserves queue (Bug 3 fix)', async () => {
    await sendAndStartStream(session)
    getActor(session).send({ type: 'SEND', prompt: 'Message A' })
    getActor(session).send({ type: 'SEND', prompt: 'Message B' })
    expect(getContext(session).pendingMessages).toHaveLength(2)
    mockSendMessage.mockRejectedValueOnce(new Error('Network failure'))
    simulateComplete(session)
    await flushMicrotasks()
    expect(getState(session)).toBe('error')
    // Bug 3 fix: Queue preserved on ERROR. The failed message (A) was requeued
    // via REQUEUE_FAILED_MESSAGE, and B remained. Queue = [A(requeued), B].
    expect(getContext(session).pendingMessages).toHaveLength(2)
    expect(getContext(session).queuePreservedOnError).toBe(true)
  })

  it('INT-MQ-008: _dequeuedContent is cleared after sendDequeued fires', async () => {
    await sendAndStartStream(session)
    getActor(session).send({ type: 'SEND', prompt: 'Content to clear' })
    expect(getContext(session).pendingMessages).toHaveLength(1)
    simulateComplete(session)
    await flushMicrotasks()
    expect(getContext(session)._dequeuedContent).toBeNull()
  })

  describe('Queue management methods', () => {
    it('clearQueue sends CLEAR_QUEUE to actor', async () => {
      await sendAndStartStream(session)
      getActor(session).send({ type: 'SEND', prompt: 'A' })
      getActor(session).send({ type: 'SEND', prompt: 'B' })
      expect(getContext(session).pendingMessages).toHaveLength(2)
      session.clearQueue()
      expect(getContext(session).pendingMessages).toHaveLength(0)
    })

    it('removeFromQueue sends REMOVE_FROM_QUEUE to actor', async () => {
      await sendAndStartStream(session)
      getActor(session).send({ type: 'SEND', prompt: 'A' })
      getActor(session).send({ type: 'SEND', prompt: 'B' })
      const queuedMessages = getContext(session).pendingMessages
      expect(queuedMessages).toHaveLength(2)
      const firstId = queuedMessages[0].id
      session.removeFromQueue(firstId)
      const remaining = getContext(session).pendingMessages
      expect(remaining).toHaveLength(1)
      expect(remaining[0].content).toBe('B')
    })
  })

  describe('Edge cases', () => {
    it('sendDequeued does not call actor.send SEND (machine already transitioned)', async () => {
      await sendAndStartStream(session)
      getActor(session).send({ type: 'SEND', prompt: 'Dequeue me' })
      const actorSendSpy = vi.spyOn(getActor(session), 'send')
      simulateComplete(session)
      await flushMicrotasks()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sendEvents = actorSendSpy.mock.calls.filter((call: any[]) => call[0] && typeof call[0] === 'object' && 'type' in call[0] && call[0].type === 'SEND')
      expect(sendEvents).toHaveLength(0)
    })

    it('sdkSessionId is passed through to sendMessage on dequeue', async () => {
      session.setRuntimeSessionId('sdk_session_123')
      await sendAndStartStream(session)
      getActor(session).send({ type: 'SEND', prompt: 'With session' })
      mockSendMessage.mockClear()
      simulateComplete(session)
      await flushMicrotasks()
      expect(mockSendMessage).toHaveBeenCalledWith('test-conv', expect.any(String), 'With session', expect.objectContaining({ sessionId: 'sdk_session_123' }))
    })

    it('projectPath is passed through to sendMessage on dequeue', async () => {
      session.setProjectPath('/Users/test/project')
      await sendAndStartStream(session)
      getActor(session).send({ type: 'SEND', prompt: 'With path' })
      mockSendMessage.mockClear()
      simulateComplete(session)
      await flushMicrotasks()
      expect(mockSendMessage).toHaveBeenCalledWith('test-conv', expect.any(String), 'With path', expect.objectContaining({ projectPath: '/Users/test/project' }))
    })

    it('consecutive dequeues process the full queue', async () => {
      await sendAndStartStream(session)
      getActor(session).send({ type: 'SEND', prompt: 'Msg A' })
      getActor(session).send({ type: 'SEND', prompt: 'Msg B' })
      getActor(session).send({ type: 'SEND', prompt: 'Msg C' })
      expect(getContext(session).pendingMessages).toHaveLength(3)
      mockSendMessage.mockClear()

      simulateComplete(session)
      await flushMicrotasks()
      expect(mockSendMessage).toHaveBeenCalledTimes(1)
      expect(mockSendMessage.mock.calls[0][2]).toBe('Msg A')
      expect(getContext(session).pendingMessages).toHaveLength(2)

      getActor(session).send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
      expect(getState(session)).toBe('streaming')
      mockSendMessage.mockClear()
      simulateComplete(session)
      await flushMicrotasks()
      expect(mockSendMessage).toHaveBeenCalledTimes(1)
      expect(mockSendMessage.mock.calls[0][2]).toBe('Msg B')
      expect(getContext(session).pendingMessages).toHaveLength(1)

      getActor(session).send({ type: 'STREAM_START', requestId: 'req_3', messageId: 'msg_3' })
      mockSendMessage.mockClear()
      simulateComplete(session)
      await flushMicrotasks()
      expect(mockSendMessage).toHaveBeenCalledTimes(1)
      expect(mockSendMessage.mock.calls[0][2]).toBe('Msg C')
      expect(getContext(session).pendingMessages).toHaveLength(0)
    })
  })
})
