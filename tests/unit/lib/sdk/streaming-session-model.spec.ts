/**
 * StreamingSession - Model Pass-Through Tests
 *
 * Tests that StreamingSession.setModel() correctly passes the model
 * value through to sendMessage() in both send() and sendDequeued() paths.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks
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

// =============================================================================
// Tests
// =============================================================================

describe('StreamingSession - Model Pass-Through', () => {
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

  it('send() includes model in sendMessage options when model is set', async () => {
    session = createSession()
    session.setModel('claude-opus-4-6')

    await session.send('Hello with model')

    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith(
      'test-conversation',
      expect.any(String),
      'Hello with model',
      expect.objectContaining({ model: 'claude-opus-4-6' }),
    )
  })

  it('send() passes model as undefined when model is not set', async () => {
    session = createSession()

    await session.send('Hello without model')

    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    const options = mockSendMessage.mock.calls[0][3]
    expect(options.model).toBeUndefined()
  })

  it('sendDequeued() includes model in sendMessage options', async () => {
    session = createSession()
    session.setModel('claude-opus-4-6')

    const actor = (session as any).actor

    // Send first message (idle -> sending)
    await session.send('First message')

    // Stream start (sending -> streaming)
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    // Queue a message during streaming
    actor.send({ type: 'SEND', prompt: 'Queued with model' })

    mockSendMessage.mockClear()

    // Complete -- triggers dequeue
    simulateSessionComplete(session)

    // Allow queueMicrotask to fire
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendMessage).toHaveBeenCalledWith(
      'test-conversation',
      expect.any(String),
      'Queued with model',
      expect.objectContaining({ model: 'claude-opus-4-6' }),
    )
  })

  it('changing model between sends uses the new value', async () => {
    session = createSession()
    session.setModel('claude-sonnet-4-6')

    await session.send('First with sonnet')
    expect(mockSendMessage.mock.calls[0][3]).toEqual(
      expect.objectContaining({ model: 'claude-sonnet-4-6' }),
    )

    const actor = (session as any).actor
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    simulateSessionComplete(session)
    await new Promise((resolve) => setTimeout(resolve, 50))

    session.setModel('claude-opus-4-6')
    mockSendMessage.mockClear()

    await session.send('Second with opus')
    expect(mockSendMessage.mock.calls[0][3]).toEqual(
      expect.objectContaining({ model: 'claude-opus-4-6' }),
    )
  })

  it('setModel(undefined) clears previously set model', async () => {
    session = createSession()
    session.setModel('claude-sonnet-4-6')
    session.setModel(undefined)

    await session.send('After clearing model')

    const options = mockSendMessage.mock.calls[0][3]
    expect(options.model).toBeUndefined()
  })
})
