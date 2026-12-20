/**
 * Streaming Machine - /clear Command Flow Tests
 * Phase 3: Fix /clear Async Flow
 *
 * TDD Phase: RED - Tests for pendingClearCommand tracking.
 *
 * Tests that the streaming machine:
 * - Tracks when a /clear command is in flight (pendingClearCommand)
 * - Resets context on COMPLETE when pendingClearCommand is true
 * - Does NOT reset context on COMPLETE when pendingClearCommand is false
 * - Preserves messages on ERROR when pendingClearCommand is true
 * - Clears the flag after reset
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { createActor } from 'xstate'
import {
  streamingMachine,
  type StreamingContext,
  type ChatMessage,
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

/**
 * Helper: drive actor to streaming state with some messages
 */
function driveToStreaming(actor: StreamingActor): void {
  actor.send({ type: 'SEND', prompt: '/clear' })
  actor.send({
    type: 'STREAM_START',
    requestId: 'req-1',
    messageId: 'msg-1',
  })
}

/**
 * Helper: send COMPLETE event
 */
function sendComplete(actor: StreamingActor): void {
  actor.send({
    type: 'COMPLETE',
    stopReason: 'end_turn',
    sessionId: 'sess-1',
    costUsd: 0.01,
    tokenCount: 100,
    inputTokens: 50,
    durationMs: 1000,
  })
}

/**
 * Helper: send ERROR event
 */
function sendError(actor: StreamingActor): void {
  actor.send({
    type: 'ERROR',
    error: new Error('SDK failed'),
  })
}

// =============================================================================
// Context: pendingClearCommand field
// =============================================================================

describe('pendingClearCommand context field (Phase 3)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  // CL-1: Initial context should have pendingClearCommand: false
  it('CL-1: initial pendingClearCommand is false', () => {
    expect(getContext(actor).pendingClearCommand).toBe(false)
  })
})

// =============================================================================
// SET_PENDING_CLEAR event
// =============================================================================

describe('SET_PENDING_CLEAR event (Phase 3)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  // CL-2: SET_PENDING_CLEAR sets pendingClearCommand to true
  it('CL-2: SET_PENDING_CLEAR sets pendingClearCommand to true', () => {
    // Send a message first to get into sending state
    actor.send({ type: 'SEND', prompt: '/clear' })

    // The machine should accept SET_PENDING_CLEAR in sending state
    actor.send({ type: 'SET_PENDING_CLEAR' })

    expect(getContext(actor).pendingClearCommand).toBe(true)
  })

  // CL-3: SET_PENDING_CLEAR should not change state
  it('CL-3: SET_PENDING_CLEAR does not transition state', () => {
    actor.send({ type: 'SEND', prompt: '/clear' })
    const stateBefore = getState(actor)

    actor.send({ type: 'SET_PENDING_CLEAR' })

    expect(getState(actor)).toBe(stateBefore)
  })

  // CL-4: SET_PENDING_CLEAR works in streaming state too
  it('CL-4: SET_PENDING_CLEAR works in streaming state', () => {
    driveToStreaming(actor)
    actor.send({ type: 'SET_PENDING_CLEAR' })

    expect(getContext(actor).pendingClearCommand).toBe(true)
  })

  // CL-5: SET_PENDING_CLEAR accepted from idle (pre-send setup)
  it('CL-5: SET_PENDING_CLEAR works in idle state', () => {
    actor.send({ type: 'SET_PENDING_CLEAR' })

    expect(getContext(actor).pendingClearCommand).toBe(true)
  })
})

// =============================================================================
// COMPLETE event with pendingClearCommand
// =============================================================================

describe('COMPLETE with pendingClearCommand (Phase 3)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  // CL-6: COMPLETE resets messages when pendingClearCommand is true
  it('CL-6: COMPLETE resets messages when pendingClearCommand is true', () => {
    driveToStreaming(actor)
    actor.send({ type: 'SET_PENDING_CLEAR' })

    // Should have messages from the SEND + STREAM_START
    expect(getContext(actor).messages.length).toBeGreaterThan(0)

    sendComplete(actor)

    // After COMPLETE, messages should be cleared
    expect(getContext(actor).messages).toEqual([])
  })

  // CL-7: COMPLETE clears pendingClearCommand flag after reset
  it('CL-7: COMPLETE clears pendingClearCommand flag', () => {
    driveToStreaming(actor)
    actor.send({ type: 'SET_PENDING_CLEAR' })

    sendComplete(actor)

    expect(getContext(actor).pendingClearCommand).toBe(false)
  })

  // CL-8: COMPLETE does NOT reset messages when pendingClearCommand is false (normal flow)
  it('CL-8: COMPLETE preserves messages when pendingClearCommand is false', () => {
    // Normal message flow (not /clear)
    actor.send({ type: 'SEND', prompt: 'Hello world' })
    actor.send({
      type: 'STREAM_START',
      requestId: 'req-2',
      messageId: 'msg-2',
    })
    actor.send({ type: 'CHUNK', text: 'Hi there!' })

    sendComplete(actor)

    // Messages should be preserved
    expect(getContext(actor).messages.length).toBeGreaterThan(0)
  })

  // CL-9: After clear-on-complete, session state is preserved (conversationId, sdkSessionId)
  it('CL-9: clear-on-complete preserves session identity', () => {
    // Pre-set session IDs
    actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv-123' })
    actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'sdk-456' })

    driveToStreaming(actor)
    actor.send({ type: 'SET_PENDING_CLEAR' })
    sendComplete(actor)

    const ctx = getContext(actor)
    expect(ctx.conversationId).toBe('conv-123')
    expect(ctx.sdkSessionId).toBe('sdk-456')
  })

  // CL-10: Machine transitions to idle (not complete) after clear-on-complete
  it('CL-10: machine goes to idle after clear-on-complete', () => {
    driveToStreaming(actor)
    actor.send({ type: 'SET_PENDING_CLEAR' })
    sendComplete(actor)

    expect(getState(actor)).toBe('idle')
  })
})

// =============================================================================
// ERROR event with pendingClearCommand
// =============================================================================

describe('ERROR with pendingClearCommand (Phase 3)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  // CL-11: ERROR preserves messages when pendingClearCommand is true
  it('CL-11: ERROR preserves messages when pendingClearCommand is true', () => {
    driveToStreaming(actor)
    actor.send({ type: 'SET_PENDING_CLEAR' })

    // Capture messages before error
    const messagesBefore = getContext(actor).messages.length

    sendError(actor)

    // Messages should NOT be cleared on error
    expect(getContext(actor).messages.length).toBe(messagesBefore)
  })

  // CL-12: ERROR clears pendingClearCommand flag (no stale flag on retry)
  it('CL-12: ERROR clears pendingClearCommand flag', () => {
    driveToStreaming(actor)
    actor.send({ type: 'SET_PENDING_CLEAR' })

    sendError(actor)

    expect(getContext(actor).pendingClearCommand).toBe(false)
  })

  // CL-13: ERROR shows the error (normal error flow preserved)
  it('CL-13: ERROR still sets error in context', () => {
    driveToStreaming(actor)
    actor.send({ type: 'SET_PENDING_CLEAR' })

    sendError(actor)

    expect(getContext(actor).error).toBeTruthy()
    expect(getContext(actor).error?.message).toBe('SDK failed')
  })
})

// =============================================================================
// RESET clears pendingClearCommand
// =============================================================================

describe('RESET clears pendingClearCommand (Phase 3)', () => {
  it('CL-14: RESET clears pendingClearCommand flag', () => {
    const actor = createTestActor()

    actor.send({ type: 'SET_PENDING_CLEAR' })
    expect(getContext(actor).pendingClearCommand).toBe(true)

    actor.send({ type: 'RESET' })
    expect(getContext(actor).pendingClearCommand).toBe(false)
  })
})
