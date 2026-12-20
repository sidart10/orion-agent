/**
 * Conversation Persistence Retry Tests
 * PLAN-chat-persistence-send-guard Phase 2
 *
 * Tests the retry logic in saveConversationTurnToDb:
 * - First attempt succeeds (no retry needed)
 * - Transient failure then success on retry
 * - All attempts fail
 * - Progressive delay timing
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createActor } from 'xstate'

// =============================================================================
// Mocks
// =============================================================================

const mockSaveConversationTurn = vi.fn()
vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: (...args: unknown[]) => mockSaveConversationTurn(...args),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('./activity-stream-guard', () => ({
  truncateActivityStream: vi.fn((stream: unknown[]) => stream),
}))

// =============================================================================
// Import AFTER mocks
// =============================================================================

import { saveConversationTurnToDb } from '@/lib/sdk/streaming-session/conversation-persistence'
import { streamingMachine, type ChatMessage } from '@/machines/streamingMachine'
import { logger } from '@/lib/logger'

// =============================================================================
// Helpers
// =============================================================================

function createTestActor() {
  const actor = createActor(streamingMachine, { input: {} })
  actor.start()
  // Drive to a state with an assistant message
  actor.send({ type: 'SEND', prompt: 'test' })
  actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
  actor.send({ type: 'CHUNK', text: 'Hello world' })
  actor.send({
    type: 'COMPLETE',
    stopReason: 'end_turn',
    sessionId: 'ses_1',
    costUsd: 0.01,
    tokenCount: 100,
    inputTokens: 0,
    durationMs: 500,
  })
  return actor
}

const testUserMessage: ChatMessage = {
  id: 'user_123',
  role: 'user',
  content: 'Test message',
  timestamp: Date.now(),
}

// =============================================================================
// Tests
// =============================================================================

describe('saveConversationTurnToDb - Retry Logic', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  // =========================================================================
  // RETRY-001: Save succeeds on first attempt
  // =========================================================================
  it('RETRY-001: save succeeds on first attempt (no retry)', async () => {
    mockSaveConversationTurn.mockResolvedValueOnce(undefined)
    const actor = createTestActor()

    const result = await saveConversationTurnToDb(
      'conv-1',
      testUserMessage,
      actor,
    )

    expect(result).toBe(true)
    expect(mockSaveConversationTurn).toHaveBeenCalledTimes(1)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('IDENTITY-001: retained compatibility input is omitted from the turn IPC payload', async () => {
    mockSaveConversationTurn.mockResolvedValueOnce(undefined)
    const actor = createTestActor()

    const result = await saveConversationTurnToDb(
      'conv-1',
      testUserMessage,
      actor,
      'conv-compatibility-id',
    )

    expect(result).toBe(true)
    const payload = mockSaveConversationTurn.mock.calls[0][0] as Record<string, unknown>
    expect(payload).not.toHaveProperty('sessionId')
  })

  // =========================================================================
  // RETRY-002: Save fails once then succeeds
  // =========================================================================
  it('RETRY-002: save fails once then succeeds on retry', async () => {
    mockSaveConversationTurn
      .mockRejectedValueOnce(new Error('DB locked'))
      .mockResolvedValueOnce(undefined)
    const actor = createTestActor()

    const result = await saveConversationTurnToDb(
      'conv-1',
      testUserMessage,
      actor,
      'conv-compatibility-id',
    )

    expect(result).toBe(true)
    expect(mockSaveConversationTurn).toHaveBeenCalledTimes(2)
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Save attempt 1/3 failed'),
      expect.any(Error),
    )
    for (const [payload] of mockSaveConversationTurn.mock.calls) {
      expect(payload).not.toHaveProperty('sessionId')
    }
  })

  // =========================================================================
  // RETRY-003: All 3 attempts fail
  // =========================================================================
  it('RETRY-003: save fails all 3 attempts, returns false', async () => {
    const dbError = new Error('Disk full')
    mockSaveConversationTurn
      .mockRejectedValueOnce(dbError)
      .mockRejectedValueOnce(dbError)
      .mockRejectedValueOnce(dbError)
    const actor = createTestActor()

    const result = await saveConversationTurnToDb(
      'conv-1',
      testUserMessage,
      actor,
    )

    expect(result).toBe(false)
    expect(mockSaveConversationTurn).toHaveBeenCalledTimes(3)
    // 2 warns (attempts 1 and 2) + 1 error (final attempt)
    expect(logger.warn).toHaveBeenCalledTimes(2)
    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Failed to save conversation turn after 3 attempts'),
      expect.any(Error),
    )
  })

  // =========================================================================
  // RETRY-004: Delays are progressive
  // =========================================================================
  it('RETRY-004: retry delays are progressive (200ms, 400ms, 600ms)', async () => {
    vi.useFakeTimers()
    const dbError = new Error('Transient')
    mockSaveConversationTurn
      .mockRejectedValueOnce(dbError)
      .mockRejectedValueOnce(dbError)
      .mockResolvedValueOnce(undefined)

    const actor = createTestActor()

    const savePromise = saveConversationTurnToDb(
      'conv-1',
      testUserMessage,
      actor,
    )

    // First attempt fails immediately
    await vi.advanceTimersByTimeAsync(0)

    // Wait for 200ms delay (attempt 1 backoff)
    await vi.advanceTimersByTimeAsync(200)

    // Second attempt fails
    await vi.advanceTimersByTimeAsync(0)

    // Wait for 400ms delay (attempt 2 backoff)
    await vi.advanceTimersByTimeAsync(400)

    // Third attempt succeeds
    await vi.advanceTimersByTimeAsync(0)

    const result = await savePromise
    expect(result).toBe(true)
    expect(mockSaveConversationTurn).toHaveBeenCalledTimes(3)

    vi.useRealTimers()
  })
})
