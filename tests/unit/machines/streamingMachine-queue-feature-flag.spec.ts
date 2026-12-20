/**
 * Streaming State Machine - Message Queue Feature Flag Tests
 *
 * Verifies the ENABLE_MESSAGE_QUEUE feature flag gates enqueue behavior.
 * When disabled, SEND events in busy states are silently ignored.
 *
 * Test IDs: FF-MQ-001 through FF-MQ-004
 */

import { describe, it, expect, afterEach } from 'vitest'
import { createActor } from 'xstate'
import {
  streamingMachine,
  type StreamingContext,
} from '@/machines/streamingMachine'
import { setFeatureFlag, resetFeatureFlags } from '@/lib/feature-flags'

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

// =============================================================================
// Feature Flag Gating Tests
// =============================================================================

describe('MQ - Feature Flag Gating', () => {
  afterEach(() => {
    resetFeatureFlags()
  })

  it('FF-MQ-001: With flag OFF, SEND in streaming does NOT queue', () => {
    setFeatureFlag('ENABLE_MESSAGE_QUEUE', false)
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'First' })
    actor.send({ type: 'STREAM_START', requestId: 'r1', messageId: 'm1' })
    actor.send({ type: 'SEND', prompt: 'Should not queue' })
    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })

  it('FF-MQ-002: With flag OFF, SEND in sending does NOT queue', () => {
    setFeatureFlag('ENABLE_MESSAGE_QUEUE', false)
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'First' })
    actor.send({ type: 'SEND', prompt: 'Should not queue' })
    expect(getContext(actor).pendingMessages).toHaveLength(0)
  })

  it('FF-MQ-003: With flag ON (default), SEND in streaming queues', () => {
    // Flag defaults to true, no setFeatureFlag needed
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'First' })
    actor.send({ type: 'STREAM_START', requestId: 'r1', messageId: 'm1' })
    actor.send({ type: 'SEND', prompt: 'Should queue' })
    expect(getContext(actor).pendingMessages).toHaveLength(1)
  })

  it('FF-MQ-004: Flag toggleable at runtime via setFeatureFlag', () => {
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'First' })
    actor.send({ type: 'STREAM_START', requestId: 'r1', messageId: 'm1' })

    setFeatureFlag('ENABLE_MESSAGE_QUEUE', false)
    actor.send({ type: 'SEND', prompt: 'Not queued' })
    expect(getContext(actor).pendingMessages).toHaveLength(0)

    setFeatureFlag('ENABLE_MESSAGE_QUEUE', true)
    actor.send({ type: 'SEND', prompt: 'Queued now' })
    expect(getContext(actor).pendingMessages).toHaveLength(1)
  })
})
