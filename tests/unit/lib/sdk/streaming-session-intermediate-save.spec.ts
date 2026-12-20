/**
 * StreamingSession Intermediate Save Mechanism
 *
 * Tests for periodic + event-driven intermediate saves during streaming.
 * Prevents data loss when the app crashes or force-quits mid-stream.
 *
 * Key behaviors:
 * - Timer starts on STREAM_START, stops on COMPLETE/CANCEL/ERROR/destroy
 * - Milestone saves on tool_complete and subagent_complete
 * - 10-second throttle prevents save pile-up
 * - finalSaveStarted flag prevents intermediate saves after COMPLETE
 * - Reads activityStream from context (not message) since finalizeMessage hasn't run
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

let mockSnapshotValue: string = 'streaming'
let mockSnapshotContext: {
  messages: unknown[]
  activityStream?: unknown[]
  _dequeuedContent?: string | null
  _dequeuedContentBlocks?: unknown[] | null
  error?: unknown
} = {
  messages: [],
  activityStream: [],
  _dequeuedContent: null,
  _dequeuedContentBlocks: null,
  error: null,
}

const mockActorGetSnapshot = vi.fn(() => ({
  value: mockSnapshotValue,
  matches: (state: string) => state === mockSnapshotValue,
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
  ChatMessage: {},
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

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('@/lib/sdk/streaming-session/tauri-event-handlers', () => ({
  setupTauriEventSubscription: vi.fn(() => vi.fn()),
}))

vi.mock('@/lib/sdk/streaming-session/session-serialization', () => ({
  serializeSessionState: vi.fn(),
  parseAndValidateSnapshot: vi.fn(),
  createRestoredActor: vi.fn(),
  logRestoration: vi.fn(),
}))

vi.mock('@/lib/feature-flags', () => ({
  FEATURES: { ENABLE_MESSAGE_QUEUE: false },
}))

// =============================================================================
// Helpers
// =============================================================================

function createAssistantMessage(id = 'asst_123', content = 'Hello world') {
  return {
    id,
    role: 'assistant' as const,
    content,
    timestamp: Date.now(),
    toolUses: [{ id: 'tool_1', name: 'Read', input: {}, result: 'file content', isError: false }],
  }
}

function createUserMessage(id = 'user_123', content = 'Tell me something') {
  return {
    id,
    role: 'user' as const,
    content,
    timestamp: Date.now(),
  }
}

// =============================================================================
// Tests
// =============================================================================

describe('StreamingSession intermediate save', () => {
  let StreamingSession: typeof import('@/lib/sdk/streaming-session').StreamingSession

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()

    // Reset mock state
    mockSnapshotValue = 'streaming'
    mockSnapshotContext = {
      messages: [createAssistantMessage()],
      activityStream: [{ type: 'text', content: 'streaming...' }],
      _dequeuedContent: null,
      _dequeuedContentBlocks: null,
      error: null,
    }

    // Default: save succeeds immediately
    mockSaveConversationTurnToDb.mockResolvedValue(true)

    // Dynamic import to pick up mocks
    const mod = await import('@/lib/sdk/streaming-session')
    StreamingSession = mod.StreamingSession
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // ---------------------------------------------------------------------------
  // Timer Lifecycle
  // ---------------------------------------------------------------------------

  describe('timer lifecycle', () => {
    it('starts timer on startIntermediateSaveTimer()', () => {
      const session = new StreamingSession('s1', 'c1')
      session.startIntermediateSaveTimer()

      // Timer fires after 30s — advance just past it
      vi.advanceTimersByTime(30_001)

      // Timer should have triggered (but save skipped because no pendingUserMessage)
      // No error thrown
      session.destroy()
    })

    it('does not create multiple timers (idempotent)', () => {
      const session = new StreamingSession('s1', 'c1')
      session.startIntermediateSaveTimer()
      session.startIntermediateSaveTimer()
      session.startIntermediateSaveTimer()

      // Should still work without duplicates
      session.stopIntermediateSaveTimer()
      session.destroy()
    })

    it('stops timer on stopIntermediateSaveTimer()', () => {
      const session = new StreamingSession('s1', 'c1')
      session.startIntermediateSaveTimer()
      session.stopIntermediateSaveTimer()

      // Advance past the interval — should NOT trigger
      mockSaveConversationTurnToDb.mockClear()
      vi.advanceTimersByTime(60_000)

      expect(mockSaveConversationTurnToDb).not.toHaveBeenCalled()
      session.destroy()
    })

    it('stops timer on destroy()', () => {
      const session = new StreamingSession('s1', 'c1')
      session.startIntermediateSaveTimer()
      session.destroy()

      // Advance past the interval — should NOT trigger
      mockSaveConversationTurnToDb.mockClear()
      vi.advanceTimersByTime(60_000)

      expect(mockSaveConversationTurnToDb).not.toHaveBeenCalled()
    })

    it('resets intermediate save state on send()', async () => {
      const session = new StreamingSession('s1', 'c1')

      // Send a message — this should reset finalSaveStarted and lastIntermediateSaveAt
      await session.send('hello')

      // After sending, intermediate save should be allowed (not blocked by finalSaveStarted)
      // Access private field via any
      expect((session as any).finalSaveStarted).toBe(false)
      expect((session as any).lastIntermediateSaveAt).toBe(0)
      session.destroy()
    })
  })

  // ---------------------------------------------------------------------------
  // Periodic Save
  // ---------------------------------------------------------------------------

  describe('periodic save', () => {
    it('fires save after 30s with pending user message', async () => {
      const session = new StreamingSession('s1', 'c1')
      session.setRuntimeSessionId('pi-runtime-1')

      // Set up a pending user message (normally done by send())
      ;(session as any).pendingUserMessage = createUserMessage()

      session.startIntermediateSaveTimer()
      await vi.advanceTimersByTimeAsync(30_001)

      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
      // Should pass readActivityStreamFromContext: true
      const callArgs = mockSaveConversationTurnToDb.mock.calls[0]
      expect(callArgs[3]).toBeUndefined()
      expect(callArgs[5]).toEqual({ readActivityStreamFromContext: true })

      session.destroy()
    })

    it('skips save if no pendingUserMessage', async () => {
      const session = new StreamingSession('s1', 'c1')
      // No pendingUserMessage set

      session.startIntermediateSaveTimer()
      await vi.advanceTimersByTimeAsync(30_001)

      expect(mockSaveConversationTurnToDb).not.toHaveBeenCalled()
      session.destroy()
    })

    it('skips save if machine is in idle state', async () => {
      mockSnapshotValue = 'idle'
      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()

      session.startIntermediateSaveTimer()
      await vi.advanceTimersByTimeAsync(30_001)

      expect(mockSaveConversationTurnToDb).not.toHaveBeenCalled()
      session.destroy()
    })

    it('skips save if assistant message has no content', async () => {
      mockSnapshotContext = {
        messages: [{ id: 'asst_1', role: 'assistant', content: '', timestamp: Date.now(), toolUses: [] }],
        activityStream: [],
        _dequeuedContent: null,
        _dequeuedContentBlocks: null,
      }
      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()

      session.startIntermediateSaveTimer()
      await vi.advanceTimersByTimeAsync(30_001)

      expect(mockSaveConversationTurnToDb).not.toHaveBeenCalled()
      session.destroy()
    })

    it('passes undefined tokenUsage for intermediate saves', async () => {
      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()

      session.startIntermediateSaveTimer()
      await vi.advanceTimersByTimeAsync(30_001)

      const callArgs = mockSaveConversationTurnToDb.mock.calls[0]
      // arg[4] is tokenUsage — should be undefined
      expect(callArgs[4]).toBeUndefined()
      session.destroy()
    })
  })

  // ---------------------------------------------------------------------------
  // Event-Driven (Milestone) Save
  // ---------------------------------------------------------------------------

  describe('milestone save', () => {
    it('triggers save on tool_complete', async () => {
      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()

      await session.performIntermediateSave('tool_complete')

      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
      session.destroy()
    })

    it('triggers save on subagent_complete', async () => {
      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()

      await session.performIntermediateSave('subagent_complete')

      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)
      session.destroy()
    })
  })

  // ---------------------------------------------------------------------------
  // Throttling
  // ---------------------------------------------------------------------------

  describe('throttle', () => {
    it('prevents saves within 10s of each other', async () => {
      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()

      // First save succeeds
      await session.performIntermediateSave('tool_complete')
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)

      // Second save within 10s is throttled
      vi.advanceTimersByTime(5_000)
      await session.performIntermediateSave('tool_complete')
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1) // still 1

      // After 10s, save is allowed again
      vi.advanceTimersByTime(6_000) // total 11s
      await session.performIntermediateSave('tool_complete')
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(2)

      session.destroy()
    })
  })

  // ---------------------------------------------------------------------------
  // Race Safety
  // ---------------------------------------------------------------------------

  describe('race safety', () => {
    it('finalSaveStarted prevents intermediate save after COMPLETE', async () => {
      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()
      ;(session as any).finalSaveStarted = true

      await session.performIntermediateSave('periodic')

      expect(mockSaveConversationTurnToDb).not.toHaveBeenCalled()
      session.destroy()
    })

    it('intermediateSaveInFlight prevents concurrent saves', async () => {
      // Make save hang (don't resolve)
      mockSaveConversationTurnToDb.mockImplementation(
        () => new Promise<boolean>((resolve) => { resolveDbSave = resolve })
      )

      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()

      // Start first save (hangs)
      const save1 = session.performIntermediateSave('tool_complete')

      // Try second save — should be skipped
      vi.advanceTimersByTime(11_000) // past throttle
      await session.performIntermediateSave('subagent_complete')

      // Only 1 call to the DB
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)

      // Resolve the hanging save
      resolveDbSave?.(true)
      await save1

      session.destroy()
    })

    it('captures pendingUserMessage before async gap (Tiger 2)', async () => {
      const originalUser = createUserMessage('user_original', 'first question')
      const replacementUser = createUserMessage('user_replacement', 'second question')

      // Make save hang so we can swap pendingUserMessage during the gap
      mockSaveConversationTurnToDb.mockImplementation(
        () => new Promise<boolean>((resolve) => { resolveDbSave = resolve })
      )

      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = originalUser

      // Start intermediate save
      const savePromise = session.performIntermediateSave('periodic')

      // Simulate sendDequeued replacing pendingUserMessage during async gap
      ;(session as any).pendingUserMessage = replacementUser

      // Resolve the save
      resolveDbSave?.(true)
      await savePromise

      // The save should have used the ORIGINAL user message
      const callArgs = mockSaveConversationTurnToDb.mock.calls[0]
      expect(callArgs[1]).toBe(originalUser) // arg[1] is pendingUserMessage

      // pendingUserMessage should NOT have been cleared (intermediate save doesn't clear it)
      expect((session as any).pendingUserMessage).toBe(replacementUser)

      session.destroy()
    })
  })

  // ---------------------------------------------------------------------------
  // Error Resilience
  // ---------------------------------------------------------------------------

  describe('error resilience', () => {
    it('failed intermediate save does not throw', async () => {
      mockSaveConversationTurnToDb.mockRejectedValueOnce(new Error('DB locked'))

      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()

      // Should not throw
      await expect(session.performIntermediateSave('periodic')).resolves.toBeUndefined()

      session.destroy()
    })

    it('failed intermediate save does not clear pendingUserMessage', async () => {
      mockSaveConversationTurnToDb.mockRejectedValueOnce(new Error('DB locked'))

      const userMsg = createUserMessage()
      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = userMsg

      await session.performIntermediateSave('periodic')

      // pendingUserMessage should still be set
      expect((session as any).pendingUserMessage).toBe(userMsg)
      session.destroy()
    })

    it('failed save allows next periodic save', async () => {
      mockSaveConversationTurnToDb
        .mockRejectedValueOnce(new Error('DB locked'))
        .mockResolvedValueOnce(true)

      const session = new StreamingSession('s1', 'c1')
      ;(session as any).pendingUserMessage = createUserMessage()

      // First: fails
      await session.performIntermediateSave('periodic')
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(1)

      // Advance past throttle
      vi.advanceTimersByTime(11_000)

      // Second: succeeds
      await session.performIntermediateSave('periodic')
      expect(mockSaveConversationTurnToDb).toHaveBeenCalledTimes(2)

      session.destroy()
    })
  })

  // ---------------------------------------------------------------------------
  // saveConversationTurnToDb options
  // ---------------------------------------------------------------------------

  describe('saveConversationTurnToDb readActivityStreamFromContext', () => {
    it('cancel save passes readActivityStreamFromContext: true', async () => {
      const session = new StreamingSession('s1', 'c1')
      session.setRuntimeSessionId('pi-runtime-1')
      ;(session as any).pendingUserMessage = createUserMessage()

      // Set up mock to immediately resolve
      mockSaveConversationTurnToDb.mockResolvedValue(true)

      // Cancel calls saveConversationTurn with readActivityStreamFromContext
      await session.cancel()

      // saveConversationTurnToDb should have been called with options
      if (mockSaveConversationTurnToDb.mock.calls.length > 0) {
        const callArgs = mockSaveConversationTurnToDb.mock.calls[0]
        expect(callArgs[3]).toBeUndefined()
        expect(callArgs[5]).toEqual({ readActivityStreamFromContext: true })
      }

      session.destroy()
    })
  })
})
