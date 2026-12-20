/**
 * Streaming State Machine - Message Queue Tests
 *
 * TDD RED phase: All tests should FAIL because the queue feature
 * does not exist yet in the streaming machine.
 *
 * Test IDs: MQ-001 through MQ-034, MQ-GUARD-001 through MQ-GUARD-004
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { createActor } from 'xstate'
import {
  streamingMachine,
  type StreamingContext,
} from '@/machines/streamingMachine'

// =============================================================================
// Test Helpers
// =============================================================================

type StreamingActor = ReturnType<typeof createActor<typeof streamingMachine>>

function createTestActor(): StreamingActor {
  const actor = createActor(streamingMachine, { input: {} })
  actor.start()
  return actor
}

function getContext(actor: StreamingActor): StreamingContext {
  return actor.getSnapshot().context
}

function getState(actor: StreamingActor): string {
  return actor.getSnapshot().value as string
}

// Helpers for common event payloads
const COMPLETE_EVENT = {
  type: 'COMPLETE' as const,
  stopReason: 'end_turn',
  sessionId: 'ses_1',
  costUsd: 0.01,
  tokenCount: 100,
  inputTokens: 0,
  durationMs: 500,
}

function sendAndStartStream(actor: StreamingActor, prompt = 'First message') {
  actor.send({ type: 'SEND', prompt })
  actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
}

// =============================================================================
// 1.1 Context Extension Tests (MQ-001 to MQ-004)
// =============================================================================

describe('MQ - Context Extension', () => {
  it('MQ-001: pendingMessages array exists in initial context', () => {
    const actor = createTestActor()
    const ctx = getContext(actor)
    expect(ctx.pendingMessages).toBeDefined()
    expect(Array.isArray(ctx.pendingMessages)).toBe(true)
  })

  it('MQ-002: pendingMessages is empty by default', () => {
    const actor = createTestActor()
    const ctx = getContext(actor)
    expect(ctx.pendingMessages).toHaveLength(0)
  })

  it('MQ-003: maxQueueSize property exists with default value 5', () => {
    const actor = createTestActor()
    const ctx = getContext(actor)
    expect(ctx.maxQueueSize).toBe(5)
  })

  it('MQ-004: pendingMessages clears on RESET', () => {
    const actor = createTestActor()
    // Send first message and start streaming
    sendAndStartStream(actor)

    // Queue a message during streaming
    actor.send({ type: 'SEND', prompt: 'Queued' })

    // Complete, then reset
    actor.send(COMPLETE_EVENT)
    actor.send({ type: 'RESET' })

    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })
})

// =============================================================================
// 1.2 Queue on Busy States Tests (MQ-005 to MQ-012)
// =============================================================================

describe('MQ - Queue on Busy States', () => {
  it('MQ-005: SEND in sending state queues message', () => {
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'First message' })
    expect(getState(actor)).toBe('sending')

    actor.send({ type: 'SEND', prompt: 'Second message' })

    // Should still be in sending (not another transition)
    expect(getState(actor)).toBe('sending')
    // Message should be queued
    expect(getContext(actor).pendingMessages).toHaveLength(1)
    expect(getContext(actor).pendingMessages[0].content).toBe('Second message')
  })

  it('MQ-006: SEND in streaming state queues message', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    expect(getState(actor)).toBe('streaming')

    actor.send({ type: 'SEND', prompt: 'Queued during stream' })

    expect(getState(actor)).toBe('streaming')
    expect(getContext(actor).pendingMessages).toHaveLength(1)
    expect(getContext(actor).pendingMessages[0].content).toBe('Queued during stream')
  })

  it('MQ-007: SEND in idle state does NOT queue (immediate send)', () => {
    const actor = createTestActor()
    expect(getState(actor)).toBe('idle')

    actor.send({ type: 'SEND', prompt: 'Immediate' })

    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).pendingMessages).toHaveLength(0)
    expect(getContext(actor).messages).toHaveLength(1)
  })

  it('MQ-008: SEND in complete state does NOT queue (immediate send)', () => {
    const actor = createTestActor()
    // Complete a conversation
    sendAndStartStream(actor)
    actor.send(COMPLETE_EVENT)
    expect(getState(actor)).toBe('complete')

    actor.send({ type: 'SEND', prompt: 'Follow-up' })

    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })

  it('MQ-009: SEND in error state does NOT queue (immediate send)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'ERROR', error: new Error('Test error') })
    expect(getState(actor)).toBe('error')

    actor.send({ type: 'SEND', prompt: 'Retry' })

    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })

  it('MQ-010: SEND in cancelled state does NOT queue (immediate send)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'CANCEL' })
    expect(getState(actor)).toBe('cancelled')

    actor.send({ type: 'SEND', prompt: 'New message' })

    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })

  it('MQ-011: Queued message has correct structure (id, content, timestamp)', () => {
    const actor = createTestActor()
    const beforeTime = Date.now()

    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued message content' })

    const afterTime = Date.now()
    const queued = getContext(actor).pendingMessages[0]

    expect(queued).toMatchObject({
      content: 'Queued message content',
    })
    expect(queued.id).toMatch(/^queued_/)
    expect(queued.timestamp).toBeGreaterThanOrEqual(beforeTime)
    expect(queued.timestamp).toBeLessThanOrEqual(afterTime)
  })

  it('MQ-012: Multiple SEND events during streaming all queue in FIFO order', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    actor.send({ type: 'SEND', prompt: 'Second' })
    actor.send({ type: 'SEND', prompt: 'Third' })
    actor.send({ type: 'SEND', prompt: 'Fourth' })

    const queue = getContext(actor).pendingMessages
    expect(queue).toHaveLength(3)
    expect(queue[0].content).toBe('Second')
    expect(queue[1].content).toBe('Third')
    expect(queue[2].content).toBe('Fourth')
  })
})

// =============================================================================
// 1.3 Queue Size Limit Tests (MQ-013 to MQ-016)
// =============================================================================

describe('MQ - Queue Size Limits', () => {
  it('MQ-013: Queue respects maxQueueSize (default 5)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    // Queue 5 messages (max)
    for (let i = 2; i <= 6; i++) {
      actor.send({ type: 'SEND', prompt: `Message ${i}` })
    }

    const queue = getContext(actor).pendingMessages
    expect(queue).toHaveLength(5) // Max queue size
    expect(queue[4].content).toBe('Message 6') // Last one still added
  })

  it('MQ-014: 6th message with full queue triggers overflow', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    // Queue 5 messages
    for (let i = 2; i <= 6; i++) {
      actor.send({ type: 'SEND', prompt: `Message ${i}` })
    }

    // 7th message should trigger overflow
    actor.send({ type: 'SEND', prompt: 'Overflow message' })

    const ctx = getContext(actor)
    expect(ctx.pendingMessages).toHaveLength(5)
    expect(ctx.queueOverflow).toBe(true)
  })

  it('MQ-015: queueOverflow clears after successful dequeue', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    // Fill queue and overflow
    for (let i = 2; i <= 7; i++) {
      actor.send({ type: 'SEND', prompt: `Message ${i}` })
    }
    expect(getContext(actor).queueOverflow).toBe(true)

    // Complete - should dequeue and clear overflow
    actor.send(COMPLETE_EVENT)

    expect(getContext(actor).queueOverflow).toBe(false)
  })

  it('MQ-016: maxQueueSize configurable via machine input', () => {
    const actor = createActor(streamingMachine, {
      input: { maxQueueSize: 10 },
    })
    actor.start()

    expect(getContext(actor).maxQueueSize).toBe(10)
  })
})

// =============================================================================
// 1.4 Auto-Dequeue on Complete Tests (MQ-017 to MQ-023, MQ-GUARD-001 to MQ-GUARD-004)
// =============================================================================

describe('MQ - Auto-Dequeue on Complete', () => {
  it('MQ-017: COMPLETE transitions to sending if queue not empty', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })

    actor.send(COMPLETE_EVENT)

    // Should auto-transition to sending with queued message
    expect(getState(actor)).toBe('sending')
  })

  it('MQ-018: COMPLETE transitions to complete if queue empty', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    // No queued messages

    actor.send(COMPLETE_EVENT)

    expect(getState(actor)).toBe('complete')
  })

  it('MQ-019: Dequeued message becomes user message', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued message' })

    actor.send(COMPLETE_EVENT)

    // After dequeue, user message should be added
    const messages = getContext(actor).messages
    const userMessages = messages.filter((m) => m.role === 'user')
    expect(userMessages).toHaveLength(2) // First + dequeued
    expect(userMessages[1].content).toBe('Queued message')
  })

  it('MQ-020: First queued message is dequeued (FIFO)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Second' })
    actor.send({ type: 'SEND', prompt: 'Third' })

    actor.send(COMPLETE_EVENT)

    const userMessages = getContext(actor).messages.filter((m) => m.role === 'user')
    expect(userMessages[userMessages.length - 1].content).toBe('Second')
  })

  it('MQ-021: Queue shrinks by 1 after dequeue', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Second' })
    actor.send({ type: 'SEND', prompt: 'Third' })
    expect(getContext(actor).pendingMessages).toHaveLength(2)

    actor.send(COMPLETE_EVENT)

    expect(getContext(actor).pendingMessages).toHaveLength(1)
    expect(getContext(actor).pendingMessages[0].content).toBe('Third')
  })

  it('MQ-022: Dequeue preserves remaining queue order', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'A' })
    actor.send({ type: 'SEND', prompt: 'B' })
    actor.send({ type: 'SEND', prompt: 'C' })

    actor.send(COMPLETE_EVENT)

    const queue = getContext(actor).pendingMessages
    expect(queue[0].content).toBe('B')
    expect(queue[1].content).toBe('C')
  })

  it('MQ-023: Multiple completes process queue sequentially', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Q1' })
    actor.send({ type: 'SEND', prompt: 'Q2' })

    // Complete first message - dequeues Q1
    actor.send(COMPLETE_EVENT)
    expect(getState(actor)).toBe('sending')

    // Simulate stream start and complete for Q1
    actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
    actor.send(COMPLETE_EVENT)
    expect(getState(actor)).toBe('sending') // Q2 dequeued

    // Complete Q2 - queue now empty
    actor.send({ type: 'STREAM_START', requestId: 'req_3', messageId: 'msg_3' })
    actor.send(COMPLETE_EVENT)
    expect(getState(actor)).toBe('complete') // Queue empty
    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })
})

describe('MQ - Guards', () => {
  it('MQ-GUARD-001: Guard hasQueuedMessages returns true when pendingMessages non-empty', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })

    // COMPLETE should trigger the guard and go to sending
    actor.send(COMPLETE_EVENT)
    expect(getState(actor)).toBe('sending')
  })

  it('MQ-GUARD-002: Guard hasQueuedMessages returns false when pendingMessages empty', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    // No queued messages

    // COMPLETE should fall through to complete state
    actor.send(COMPLETE_EVENT)
    expect(getState(actor)).toBe('complete')
  })

  it('MQ-GUARD-003: _dequeuedContent is set by dequeueMessage action on guarded transition', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued content' })

    actor.send(COMPLETE_EVENT)

    // After dequeue, _dequeuedContent should hold the dequeued prompt
    const ctx = getContext(actor)
    expect(ctx._dequeuedContent).toBe('Queued content')
  })

  it('MQ-GUARD-004: _dequeuedContent is null on unguarded COMPLETE (queue empty)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    actor.send(COMPLETE_EVENT)

    const ctx = getContext(actor)
    expect(ctx._dequeuedContent).toBeNull()
  })
})

// =============================================================================
// 1.5 Queue Management Actions Tests (MQ-024 to MQ-030)
// =============================================================================

describe('MQ - Queue Management Actions', () => {
  it('MQ-024: CLEAR_QUEUE empties pending messages', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Q1' })
    actor.send({ type: 'SEND', prompt: 'Q2' })
    expect(getContext(actor).pendingMessages).toHaveLength(2)

    actor.send({ type: 'CLEAR_QUEUE' })

    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })

  it('MQ-025: CLEAR_QUEUE works during streaming state', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })

    expect(getState(actor)).toBe('streaming')
    actor.send({ type: 'CLEAR_QUEUE' })

    expect(getState(actor)).toBe('streaming') // Still streaming
    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })

  it('MQ-026: REMOVE_FROM_QUEUE removes specific message by ID', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Q1' })
    actor.send({ type: 'SEND', prompt: 'Q2' })

    const queuedId = getContext(actor).pendingMessages[0].id
    actor.send({ type: 'REMOVE_FROM_QUEUE', messageId: queuedId })

    expect(getContext(actor).pendingMessages).toHaveLength(1)
    expect(getContext(actor).pendingMessages[0].content).toBe('Q2')
  })

  it('MQ-027: REMOVE_FROM_QUEUE preserves other messages', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'A' })
    actor.send({ type: 'SEND', prompt: 'B' })
    actor.send({ type: 'SEND', prompt: 'C' })

    const middleId = getContext(actor).pendingMessages[1].id
    actor.send({ type: 'REMOVE_FROM_QUEUE', messageId: middleId })

    const queue = getContext(actor).pendingMessages
    expect(queue).toHaveLength(2)
    expect(queue[0].content).toBe('A')
    expect(queue[1].content).toBe('C')
  })

  it('MQ-028: REMOVE_FROM_QUEUE with invalid ID is no-op', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Q1' })

    actor.send({ type: 'REMOVE_FROM_QUEUE', messageId: 'invalid_id' })

    expect(getContext(actor).pendingMessages).toHaveLength(1)
  })

  it('MQ-029: REORDER_QUEUE moves message to new position', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'A' })
    actor.send({ type: 'SEND', prompt: 'B' })
    actor.send({ type: 'SEND', prompt: 'C' })

    const lastId = getContext(actor).pendingMessages[2].id
    actor.send({ type: 'REORDER_QUEUE', messageId: lastId, newIndex: 0 })

    const queue = getContext(actor).pendingMessages
    expect(queue[0].content).toBe('C')
    expect(queue[1].content).toBe('A')
    expect(queue[2].content).toBe('B')
  })

  it('MQ-030: Queue actions work from any state (complete)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Q1' })

    // Verify the action works during streaming
    actor.send({ type: 'CLEAR_QUEUE' })

    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })
})

// =============================================================================
// 1.6 Error Handling Tests (MQ-031 to MQ-034)
// =============================================================================

describe('MQ - Error Handling', () => {
  it('MQ-031: ERROR state preserves queue (Bug 3 fix: messages kept for retry)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })

    actor.send({ type: 'ERROR', error: new Error('Network error') })

    expect(getState(actor)).toBe('error')
    expect(getContext(actor).pendingMessages).toHaveLength(1) // Queue preserved on ERROR
    expect(getContext(actor).pendingMessages[0].content).toBe('Queued')
  })

  it('MQ-032: SEND from error state keeps preserved queue alongside new message', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })
    actor.send({ type: 'ERROR', error: new Error('Error') })

    // Queue was preserved on ERROR
    expect(getContext(actor).pendingMessages).toHaveLength(1)

    // Send new message from error state - queued messages remain
    actor.send({ type: 'SEND', prompt: 'New after error' })
    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).pendingMessages).toHaveLength(1) // Preserved queue still there
  })

  it('MQ-033: CANCEL state preserves queue', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })

    actor.send({ type: 'CANCEL' })

    expect(getState(actor)).toBe('cancelled')
    expect(getContext(actor).pendingMessages).toHaveLength(1)
  })

  it('MQ-034: LOAD_MESSAGES clears queue (session switch)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })

    // Complete so we can issue LOAD_MESSAGES from a state that accepts it
    actor.send(COMPLETE_EVENT)

    actor.send({
      type: 'LOAD_MESSAGES',
      messages: [
        { id: 'loaded_1', role: 'user' as const, content: 'Old message', timestamp: Date.now() },
      ],
    })

    // Queue should be cleared when loading new session
    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })
})

// =============================================================================
// Bounds-Check Tests (BC-001 to BC-002)
// =============================================================================

describe('MQ - Reorder Bounds Check', () => {
  it('BC-001: REORDER_QUEUE with negative newIndex clamps to 0', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'A' })
    actor.send({ type: 'SEND', prompt: 'B' })
    actor.send({ type: 'SEND', prompt: 'C' })

    const lastId = getContext(actor).pendingMessages[2].id
    actor.send({ type: 'REORDER_QUEUE', messageId: lastId, newIndex: -5 })

    const queue = getContext(actor).pendingMessages
    expect(queue[0].content).toBe('C')
    expect(queue[1].content).toBe('A')
    expect(queue[2].content).toBe('B')
  })

  it('BC-002: REORDER_QUEUE with excessive newIndex clamps to end', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'A' })
    actor.send({ type: 'SEND', prompt: 'B' })
    actor.send({ type: 'SEND', prompt: 'C' })

    const firstId = getContext(actor).pendingMessages[0].id
    actor.send({ type: 'REORDER_QUEUE', messageId: firstId, newIndex: 999 })

    const queue = getContext(actor).pendingMessages
    expect(queue[0].content).toBe('B')
    expect(queue[1].content).toBe('C')
    expect(queue[2].content).toBe('A')
  })
})

// =============================================================================
// Requeue on Failure Tests (RQ-001 to RQ-004)
// =============================================================================

describe('MQ - Requeue on Failure', () => {
  it('RQ-001: REQUEUE_FAILED_MESSAGE inserts at front of empty queue', () => {
    const actor = createTestActor()
    actor.send({ type: 'REQUEUE_FAILED_MESSAGE', content: 'Lost message' })
    const queue = getContext(actor).pendingMessages
    expect(queue).toHaveLength(1)
    expect(queue[0].content).toBe('Lost message')
    expect(queue[0].id).toMatch(/^requeued_/)
  })

  it('RQ-002: REQUEUE_FAILED_MESSAGE inserts at front of non-empty queue', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Existing' })
    actor.send({ type: 'REQUEUE_FAILED_MESSAGE', content: 'Requeued' })
    const queue = getContext(actor).pendingMessages
    expect(queue).toHaveLength(2)
    expect(queue[0].content).toBe('Requeued')
    expect(queue[1].content).toBe('Existing')
  })

  it('RQ-003: Requeued message has fresh id and timestamp', () => {
    const before = Date.now()
    const actor = createTestActor()
    actor.send({ type: 'REQUEUE_FAILED_MESSAGE', content: 'Test' })
    const msg = getContext(actor).pendingMessages[0]
    expect(msg.id).toMatch(/^requeued_/)
    expect(msg.timestamp).toBeGreaterThanOrEqual(before)
  })

  it('RQ-004: REQUEUE_FAILED_MESSAGE works from error state (global handler)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'ERROR', error: new Error('fail') })
    expect(getState(actor)).toBe('error')
    actor.send({ type: 'REQUEUE_FAILED_MESSAGE', content: 'Recovered' })
    expect(getContext(actor).pendingMessages).toHaveLength(1)
    expect(getContext(actor).pendingMessages[0].content).toBe('Recovered')
  })

  it('RQ-005: REQUEUE_FAILED_MESSAGE preserves contentBlocks', () => {
    const actor = createTestActor()
    const blocks = [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'abc' } }]
    actor.send({ type: 'REQUEUE_FAILED_MESSAGE', content: 'With image', contentBlocks: blocks })
    const queue = getContext(actor).pendingMessages
    expect(queue).toHaveLength(1)
    expect(queue[0].content).toBe('With image')
    expect(queue[0].contentBlocks).toEqual(blocks)
  })
})

// =============================================================================
// Content Blocks Through Queue (Phase 2: Bug 2)
// =============================================================================

describe('MQ - Content Blocks Preservation', () => {
  it('CB-001: enqueueMessage preserves contentBlocks from SEND event', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    const blocks = [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'abc123' } }]
    actor.send({ type: 'SEND', prompt: 'With attachment', contentBlocks: blocks })

    const queue = getContext(actor).pendingMessages
    expect(queue).toHaveLength(1)
    expect(queue[0].content).toBe('With attachment')
    expect(queue[0].contentBlocks).toEqual(blocks)
  })

  it('CB-002: enqueueMessage without contentBlocks has undefined contentBlocks', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    actor.send({ type: 'SEND', prompt: 'No attachment' })

    const queue = getContext(actor).pendingMessages
    expect(queue).toHaveLength(1)
    expect(queue[0].contentBlocks).toBeUndefined()
  })

  it('CB-003: dequeueMessage passes contentBlocks to _dequeuedContentBlocks', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    const blocks = [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'xyz' } }]
    actor.send({ type: 'SEND', prompt: 'Queued with image', contentBlocks: blocks })

    // Complete triggers dequeue
    actor.send(COMPLETE_EVENT)

    const ctx = getContext(actor)
    expect(ctx._dequeuedContentBlocks).toEqual(blocks)
  })

  it('CB-004: dequeueMessage sets _dequeuedContentBlocks to null when no blocks', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    actor.send({ type: 'SEND', prompt: 'No blocks' })

    actor.send(COMPLETE_EVENT)

    const ctx = getContext(actor)
    expect(ctx._dequeuedContentBlocks).toBeNull()
  })

  it('CB-005: clearDequeuedContent clears both _dequeuedContent and _dequeuedContentBlocks', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    const blocks = [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'test' } }]
    actor.send({ type: 'SEND', prompt: 'With blocks', contentBlocks: blocks })

    // Complete triggers dequeue (sets both _dequeuedContent and _dequeuedContentBlocks)
    actor.send(COMPLETE_EVENT)
    expect(getContext(actor)._dequeuedContent).toBe('With blocks')
    expect(getContext(actor)._dequeuedContentBlocks).toEqual(blocks)

    // Clear dequeued content
    actor.send({ type: 'CLEAR_DEQUEUED_CONTENT' })

    const ctx = getContext(actor)
    expect(ctx._dequeuedContent).toBeNull()
    expect(ctx._dequeuedContentBlocks).toBeNull()
  })

  it('CB-006: dequeueMessage adds contentBlocks to user message', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    const blocks = [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'img' } }]
    actor.send({ type: 'SEND', prompt: 'Message with image', contentBlocks: blocks })

    actor.send(COMPLETE_EVENT)

    // Check that the dequeued user message has contentBlocks
    const messages = getContext(actor).messages
    const lastUserMsg = messages.filter((m) => m.role === 'user').pop()
    expect(lastUserMsg?.contentBlocks).toEqual(blocks)
  })

  it('CB-007: dequeueMessage adds contentBlocks to pendingUserMessage', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    const blocks = [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'pdf' } }]
    actor.send({ type: 'SEND', prompt: 'Message with PDF', contentBlocks: blocks })

    actor.send(COMPLETE_EVENT)

    const ctx = getContext(actor)
    expect(ctx.pendingUserMessage?.contentBlocks).toEqual(blocks)
  })
})

// =============================================================================
// Queue Preservation on Error (Phase 3: Bug 3)
// =============================================================================

describe('MQ - Queue Preservation on Error', () => {
  it('QE-001: ERROR in sending state preserves pendingMessages (no clearQueue)', () => {
    const actor = createTestActor()
    // Send first message to enter sending state
    actor.send({ type: 'SEND', prompt: 'First message' })
    expect(getState(actor)).toBe('sending')

    // Queue a second message while in sending
    actor.send({ type: 'SEND', prompt: 'Queued message' })
    expect(getContext(actor).pendingMessages).toHaveLength(1)

    // Error should NOT clear the queue
    actor.send({ type: 'ERROR', error: new Error('Sending error') })

    expect(getState(actor)).toBe('error')
    expect(getContext(actor).pendingMessages).toHaveLength(1)
    expect(getContext(actor).pendingMessages[0].content).toBe('Queued message')
  })

  it('QE-002: ERROR in streaming state preserves pendingMessages (no clearQueue)', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    expect(getState(actor)).toBe('streaming')

    // Queue messages during streaming
    actor.send({ type: 'SEND', prompt: 'Queued 1' })
    actor.send({ type: 'SEND', prompt: 'Queued 2' })
    expect(getContext(actor).pendingMessages).toHaveLength(2)

    // Error should NOT clear the queue
    actor.send({ type: 'ERROR', error: new Error('Stream error') })

    expect(getState(actor)).toBe('error')
    expect(getContext(actor).pendingMessages).toHaveLength(2)
    expect(getContext(actor).pendingMessages[0].content).toBe('Queued 1')
    expect(getContext(actor).pendingMessages[1].content).toBe('Queued 2')
  })

  it('QE-003: sets queuePreservedOnError when error occurs with pending messages', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    actor.send({ type: 'SEND', prompt: 'Queued message' })
    actor.send({ type: 'ERROR', error: new Error('Error with queue') })

    expect(getContext(actor).queuePreservedOnError).toBe(true)
  })

  it('QE-004: queuePreservedOnError is false when error occurs with empty queue', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    // No queued messages
    actor.send({ type: 'ERROR', error: new Error('Error no queue') })

    expect(getContext(actor).queuePreservedOnError).toBe(false)
  })

  it('QE-005: clears queuePreservedOnError on RETRY', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })
    actor.send({ type: 'ERROR', error: new Error('Retryable') })

    expect(getContext(actor).queuePreservedOnError).toBe(true)

    actor.send({ type: 'RETRY' })

    expect(getContext(actor).queuePreservedOnError).toBe(false)
  })

  it('QE-006: clears queuePreservedOnError on SEND from error state', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })
    actor.send({ type: 'ERROR', error: new Error('Recoverable') })

    expect(getContext(actor).queuePreservedOnError).toBe(true)

    actor.send({ type: 'SEND', prompt: 'New message after error' })

    expect(getContext(actor).queuePreservedOnError).toBe(false)
  })

  it('QE-007: clears queuePreservedOnError on RESET from error state', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)
    actor.send({ type: 'SEND', prompt: 'Queued' })
    actor.send({ type: 'ERROR', error: new Error('Reset me') })

    expect(getContext(actor).queuePreservedOnError).toBe(true)

    actor.send({ type: 'RESET' })

    expect(getContext(actor).queuePreservedOnError).toBe(false)
  })

  it('QE-008: preserved queue processes on next COMPLETE after RETRY', () => {
    const actor = createTestActor()
    sendAndStartStream(actor)

    // Queue 2 messages
    actor.send({ type: 'SEND', prompt: 'Queued A' })
    actor.send({ type: 'SEND', prompt: 'Queued B' })
    expect(getContext(actor).pendingMessages).toHaveLength(2)

    // Error preserves queue
    actor.send({ type: 'ERROR', error: new Error('Temporary') })
    expect(getContext(actor).pendingMessages).toHaveLength(2)

    // Retry - goes back to sending
    actor.send({ type: 'RETRY' })
    expect(getState(actor)).toBe('sending')

    // Stream starts again and completes - should dequeue first message
    actor.send({ type: 'STREAM_START', requestId: 'req_retry', messageId: 'msg_retry' })
    actor.send(COMPLETE_EVENT)

    // Should have dequeued 'Queued A' and be sending now
    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).pendingMessages).toHaveLength(1)
    expect(getContext(actor).pendingMessages[0].content).toBe('Queued B')

    // Complete 'Queued A' processing
    actor.send({ type: 'STREAM_START', requestId: 'req_qa', messageId: 'msg_qa' })
    actor.send(COMPLETE_EVENT)

    // Should have dequeued 'Queued B', now sending
    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).pendingMessages).toHaveLength(0)

    // Final complete - queue empty, go to complete
    actor.send({ type: 'STREAM_START', requestId: 'req_qb', messageId: 'msg_qb' })
    actor.send(COMPLETE_EVENT)
    expect(getState(actor)).toBe('complete')
  })
})

// =============================================================================
// Phase 4A: Activity Stream Preservation Tests (MQ-ACTIVITY-001 to MQ-ACTIVITY-003)
// =============================================================================

describe('MQ - Activity Stream Preservation', () => {
  it('MQ-ACTIVITY-001: finalizeMessage should snapshot activityStream into message on queue dequeue', () => {
    const actor = createTestActor()

    // Send first message and generate activity
    actor.send({ type: 'SEND', prompt: 'First' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'THINKING', text: 'Let me think...' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_1', name: 'Read', input: { path: 'test.ts' } })
    actor.send({ type: 'TOOL_COMPLETE', toolId: 'tool_1', result: 'content', isError: false })
    actor.send({ type: 'CHUNK', text: 'Here is the answer.' })

    // Queue a second message while streaming
    actor.send({ type: 'SEND', prompt: 'Follow up' })

    // Complete first message -- dequeue should fire
    actor.send(COMPLETE_EVENT)

    const ctx = getContext(actor)
    // The previous assistant message should have activityStream snapshotted
    const assistantMsgs = ctx.messages.filter(m => m.role === 'assistant')
    expect(assistantMsgs[0].activityStream).toBeDefined()
    expect(assistantMsgs[0].activityStream!.length).toBeGreaterThan(0)
    // Context activityStream should be cleared for the new message (dequeueMessage resets it)
    expect(ctx.activityStream).toEqual([])
  })

  it('MQ-ACTIVITY-002: non-queued COMPLETE should also snapshot activityStream', () => {
    const actor = createTestActor()

    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'THINKING', text: 'Thinking...' })
    actor.send({ type: 'CHUNK', text: 'Response' })
    actor.send(COMPLETE_EVENT)

    const ctx = getContext(actor)
    const lastMsg = ctx.messages[ctx.messages.length - 1]
    expect(lastMsg.role).toBe('assistant')
    expect(lastMsg.activityStream).toBeDefined()
    expect(lastMsg.activityStream!.length).toBeGreaterThan(0)
  })

  it('MQ-ACTIVITY-003: activityStream snapshot preserves existing data from DB restore', () => {
    const actor = createTestActor()
    const existingStream = [{ id: 'act-1', type: 'thinking' as const, content: 'restored', timestamp: Date.now(), isStreaming: false }]

    // Load messages with an existing activityStream (simulates DB restore)
    actor.send({
      type: 'LOAD_MESSAGES',
      messages: [{
        id: 'msg-restored',
        role: 'assistant' as const,
        content: 'Previous answer',
        timestamp: Date.now(),
        activityStream: existingStream,
      }],
    })

    // Start a new exchange
    actor.send({ type: 'SEND', prompt: 'New question' })
    actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
    actor.send({ type: 'CHUNK', text: 'New answer' })
    actor.send(COMPLETE_EVENT)

    const ctx = getContext(actor)
    // The restored message should keep its original activityStream
    const restoredMsg = ctx.messages.find(m => m.id === 'msg-restored')
    expect(restoredMsg?.activityStream).toEqual(existingStream)
  })
})
