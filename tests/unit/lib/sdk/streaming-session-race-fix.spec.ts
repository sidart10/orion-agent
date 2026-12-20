/**
 * StreamingSession.saveConversationTurn() Race Condition Fix
 *
 * TDD RED Phase - Tests written BEFORE the fix.
 * These tests verify that pendingUserMessage is NOT cleared when
 * sendDequeued() overwrites it during the async gap in saveConversationTurn().
 *
 * The race condition:
 *   1. saveConversationTurn() reads this.pendingUserMessage (message A)
 *   2. await saveConversationTurnToDb(...) starts (async gap)
 *   3. sendDequeued() fires, sets this.pendingUserMessage = message B
 *   4. saveConversationTurnToDb resolves
 *   5. BUG: this.pendingUserMessage = null  (clears message B!)
 *
 * Fix: capture reference before await, only null if reference matches.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks
// =============================================================================

const mockInvoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

const mockActorSend = vi.fn()
const mockActorStop = vi.fn()
const mockActorStart = vi.fn()
const mockActorGetPersistedSnapshot = vi.fn()

let mockSnapshotContext: {
  messages: unknown[]
  activityStream?: unknown[]
  error?: unknown
} = {
  messages: [],
  activityStream: [],
  error: null,
}

const mockActorGetSnapshot = vi.fn(() => ({
  value: 'complete',
  matches: (state: string) => state === 'complete',
  context: mockSnapshotContext,
}))

const mockActorSubscribe = vi.fn(() => ({ unsubscribe: vi.fn() }))

vi.mock('xstate', () => ({
  createActor: vi.fn(() => ({
    send: mockActorSend,
    stop: mockActorStop,
    getSnapshot: mockActorGetSnapshot,
    getPersistedSnapshot: mockActorGetPersistedSnapshot,
    subscribe: mockActorSubscribe,
    start: mockActorStart,
  })),
}))

vi.mock('@/machines/streamingMachine', () => ({
  streamingMachine: {
    id: 'streaming',
    initial: 'idle',
    context: { messages: [], activityStream: [] },
  },
}))

vi.mock('@/lib/ipc/event-buffer', () => ({
  chatEventBuffer: {
    setCurrentRequest: vi.fn(),
    setReady: vi.fn().mockResolvedValue(undefined),
    unregisterSession: vi.fn(),
    registerSession: vi.fn(),
    reset: vi.fn(),
  },
  ChatEventBuffer: vi.fn(),
}))

vi.mock('@/lib/ipc/request-registry', () => ({
  requestRegistry: {
    unregister: vi.fn(),
    register: vi.fn(),
    cleanup: vi.fn(),
  },
  getRequestRegistry: vi.fn(),
}))

// Control when saveConversationTurnToDb resolves
let resolveDbSave: ((value: boolean) => void) | null = null
const mockSaveConversationTurnToDb = vi.fn<(...args: unknown[]) => Promise<boolean>>(
  () => new Promise<boolean>((resolve) => { resolveDbSave = resolve })
)

vi.mock('@/lib/sdk/streaming-session/conversation-persistence', () => ({
  saveConversationTurnToDb: (...args: unknown[]) => mockSaveConversationTurnToDb(...args),
}))

vi.mock('@/lib/ipc/chat', () => ({
  chatCancel: vi.fn().mockResolvedValue(undefined),
  sendMessage: vi.fn().mockResolvedValue(undefined),
  subscribeToChatEvents: vi.fn().mockResolvedValue(() => {}),
  getConversationHandlers: () => new Map(),
  getSessionHandlers: () => new Map(),
  getSubscriptionRefCount: () => 0,
  chatReady: vi.fn().mockResolvedValue(true),
  getEventBuffer: vi.fn().mockReturnValue({
    setCurrentRequest: vi.fn(),
    setReady: vi.fn(),
    updateHandlers: vi.fn(),
  }),
  resetEventBuffer: vi.fn(),
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      setActiveRequest: vi.fn(),
    }),
  },
}))

// Mock logger to capture debug output
const mockLoggerDebug = vi.fn()
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: (...args: unknown[]) => mockLoggerDebug(...args),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// Mock Tauri event subscription module
vi.mock('@/lib/sdk/streaming-session/tauri-event-handlers', () => ({
  setupTauriEventSubscription: vi.fn(() => vi.fn()),
}))

// Mock session serialization module
vi.mock('@/lib/sdk/streaming-session/session-serialization', () => ({
  serializeSessionState: vi.fn(),
  parseAndValidateSnapshot: vi.fn(),
  createRestoredActor: vi.fn(),
  logRestoration: vi.fn(),
}))

// =============================================================================
// Test Data
// =============================================================================

function createAssistantMessage(id: string = 'asst_123') {
  return {
    id,
    role: 'assistant' as const,
    content: 'Here is my response.',
    timestamp: 1706788805000,
    toolUses: [],
  }
}

// =============================================================================
// Test Suite
// =============================================================================

describe('StreamingSession.saveConversationTurn() race condition fix', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resolveDbSave = null

    mockSnapshotContext = {
      messages: [createAssistantMessage()],
      activityStream: [],
      error: null,
    }
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('should pass captured reference (not live field) to saveConversationTurnToDb', async () => {
    const { StreamingSession } = await import('@/lib/sdk/streaming-session')
    const session = new StreamingSession('session_1', 'conv_1')

    // Set initial pending message
    const messageA = { id: 'user_1', role: 'user' as const, content: 'First message', timestamp: 1000 }
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageA

    // Start saveConversationTurn (it will await the DB save)
    const savePromise = (
      session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> }
    ).saveConversationTurn('sess_abc')

    // Wait for the mock to be called
    await vi.waitFor(() => {
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
    })

    // Verify it passed the captured reference, not the live field
    // The second argument should be messageA (the captured ref)
    const passedMessage = (mockSaveConversationTurnToDb.mock.calls[0] as unknown[])[1]
    expect(passedMessage).toBe(messageA)

    // Now resolve the DB save
    resolveDbSave!(true)
    await savePromise
  })

  it('should NOT clear pendingUserMessage when it was replaced during async save', async () => {
    const { StreamingSession } = await import('@/lib/sdk/streaming-session')
    const session = new StreamingSession('session_1', 'conv_1')

    // Set initial pending message (message A)
    const messageA = { id: 'user_1', role: 'user' as const, content: 'First message', timestamp: 1000 }
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageA

    // Start saveConversationTurn (will await DB save)
    const savePromise = (
      session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> }
    ).saveConversationTurn('sess_abc')

    // Wait for the DB mock to be called
    await vi.waitFor(() => {
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
    })

    // SIMULATE THE RACE: sendDequeued() overwrites pendingUserMessage during async gap
    const messageB = { id: 'user_2', role: 'user' as const, content: 'Second message', timestamp: 2000 }
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageB

    // Resolve the DB save (save succeeded for message A)
    resolveDbSave!(true)
    await savePromise

    // CRITICAL: pendingUserMessage should still be messageB (NOT null)
    const currentPending = (session as unknown as { pendingUserMessage: unknown }).pendingUserMessage
    expect(currentPending).toBe(messageB)
    expect(currentPending).not.toBeNull()
  })

  it('should clear pendingUserMessage when it was NOT replaced during async save', async () => {
    const { StreamingSession } = await import('@/lib/sdk/streaming-session')
    const session = new StreamingSession('session_1', 'conv_1')

    // Set pending message
    const messageA = { id: 'user_1', role: 'user' as const, content: 'First message', timestamp: 1000 }
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageA

    // Start and complete saveConversationTurn normally (no race)
    const savePromise = (
      session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> }
    ).saveConversationTurn('sess_abc')

    await vi.waitFor(() => {
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
    })

    // No replacement happens - resolve directly
    resolveDbSave!(true)
    await savePromise

    // Should be cleared normally since no race occurred
    const currentPending = (session as unknown as { pendingUserMessage: unknown }).pendingUserMessage
    expect(currentPending).toBeNull()
  })

  it('should log a debug message when race condition is detected', async () => {
    const { StreamingSession } = await import('@/lib/sdk/streaming-session')
    const session = new StreamingSession('session_1', 'conv_1')

    // Set initial pending message
    const messageA = { id: 'user_1', role: 'user' as const, content: 'First message', timestamp: 1000 }
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageA

    // Start saveConversationTurn
    const savePromise = (
      session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> }
    ).saveConversationTurn('sess_abc')

    await vi.waitFor(() => {
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
    })

    // Simulate race: replace pending message during async gap
    const messageB = { id: 'user_2', role: 'user' as const, content: 'Second message', timestamp: 2000 }
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageB

    // Resolve the save
    resolveDbSave!(true)
    await savePromise

    // Should log that it detected the replacement
    expect(mockLoggerDebug).toHaveBeenCalledWith(
      '[StreamingSession] pendingUserMessage replaced during save, not clearing'
    )
  })

  it('should NOT log race message when no replacement occurred', async () => {
    const { StreamingSession } = await import('@/lib/sdk/streaming-session')
    const session = new StreamingSession('session_1', 'conv_1')

    const messageA = { id: 'user_1', role: 'user' as const, content: 'First message', timestamp: 1000 }
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageA

    const savePromise = (
      session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> }
    ).saveConversationTurn('sess_abc')

    await vi.waitFor(() => {
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
    })

    // No replacement - resolve directly
    resolveDbSave!(true)
    await savePromise

    // Should NOT have the race condition log
    expect(mockLoggerDebug).not.toHaveBeenCalledWith(
      '[StreamingSession] pendingUserMessage replaced during save, not clearing'
    )
  })

  it('RACE-003: three messages queued in succession all persist', async () => {
    const { StreamingSession } = await import('@/lib/sdk/streaming-session')
    const session = new StreamingSession('session_1', 'conv_1')

    const messageA = { id: 'user_1', role: 'user' as const, content: 'First message', timestamp: 1000 }
    const messageB = { id: 'user_2', role: 'user' as const, content: 'Second message', timestamp: 2000 }
    const messageC = { id: 'user_3', role: 'user' as const, content: 'Third message', timestamp: 3000 }

    // --- Save cycle 1: messageA, with messageB arriving during async gap ---
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageA

    const savePromise1 = (
      session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> }
    ).saveConversationTurn('sess_abc')

    await vi.waitFor(() => {
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
    })

    // Verify messageA was passed to the DB save
    expect((mockSaveConversationTurnToDb.mock.calls[0] as unknown[])[1]).toBe(messageA)

    // RACE: sendDequeued sets messageB during async gap
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageB

    resolveDbSave!(true)
    await savePromise1

    // messageB must survive (not wiped)
    expect(
      (session as unknown as { pendingUserMessage: unknown }).pendingUserMessage
    ).toBe(messageB)

    // --- Save cycle 2: messageB, with messageC arriving during async gap ---
    const savePromise2 = (
      session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> }
    ).saveConversationTurn('sess_abc')

    await vi.waitFor(() => {
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(2)
    })

    // Verify messageB was passed to the DB save
    expect((mockSaveConversationTurnToDb.mock.calls[1] as unknown[])[1]).toBe(messageB)

    // RACE: sendDequeued sets messageC during async gap
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageC

    resolveDbSave!(true)
    await savePromise2

    // messageC must survive (not wiped)
    expect(
      (session as unknown as { pendingUserMessage: unknown }).pendingUserMessage
    ).toBe(messageC)

    // --- Save cycle 3: messageC, no replacement this time ---
    const savePromise3 = (
      session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> }
    ).saveConversationTurn('sess_abc')

    await vi.waitFor(() => {
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(3)
    })

    // Verify messageC was passed to the DB save
    expect((mockSaveConversationTurnToDb.mock.calls[2] as unknown[])[1]).toBe(messageC)

    // No replacement — resolve cleanly
    resolveDbSave!(true)
    await savePromise3

    // messageC should be cleared normally (no race)
    expect(
      (session as unknown as { pendingUserMessage: unknown }).pendingUserMessage
    ).toBeNull()

    // All three messages were persisted
    expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(3)
  })

  it('RACE-004: cancel during save does not wipe pendingUserMessage set by subsequent send', async () => {
    // cancel() calls saveConversationTurn at line 301.
    // If a new send() sets a new pendingUserMessage during cancel's save,
    // the same race condition applies and the fix should protect it.

    const { StreamingSession } = await import('@/lib/sdk/streaming-session')
    const session = new StreamingSession('session_1', 'conv_1')

    const messageA = { id: 'user_1', role: 'user' as const, content: 'Cancel-phase message', timestamp: 1000 }
    const messageB = { id: 'user_2', role: 'user' as const, content: 'Post-cancel message', timestamp: 2000 }

    // Set messageA as pending and give the session an active request so cancel() enters the IPC path
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageA

    // cancel() internally calls this.saveConversationTurn(this.sdkSessionId ?? undefined)
    // We use saveConversationTurn directly to isolate the race behavior (same code path)
    const savePromise = (
      session as unknown as { saveConversationTurn: (sdkSessionId?: string) => Promise<void> }
    ).saveConversationTurn('sess_abc')

    await vi.waitFor(() => {
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
    })

    // Verify messageA was captured and passed to the DB save
    expect((mockSaveConversationTurnToDb.mock.calls[0] as unknown[])[1]).toBe(messageA)

    // RACE: A new send() queues messageB while cancel's save is in-flight
    ;(session as unknown as { pendingUserMessage: unknown }).pendingUserMessage = messageB

    // Resolve cancel's save
    resolveDbSave!(true)
    await savePromise

    // CRITICAL: messageB must survive — cancel's save was for messageA, not messageB
    const currentPending = (session as unknown as { pendingUserMessage: unknown }).pendingUserMessage
    expect(currentPending).toBe(messageB)
    expect(currentPending).not.toBeNull()
  })
})
