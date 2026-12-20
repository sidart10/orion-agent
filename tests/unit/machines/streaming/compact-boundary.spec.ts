/**
 * Phase 2: Compact Boundary UI Notification
 *
 * Tests for:
 * - CompactBoundaryEvent type includes conversationId
 * - COMPACT_BOUNDARY event in XState machine sets lastCompactBoundary context
 * - lastCompactBoundary defaults to null in initialContext
 * - COMPACT_BOUNDARY works from any state (root-level handler)
 */

import { describe, it, expect } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine } from '@/machines/streaming/machine'
import { initialContext } from '@/machines/streaming/context'

describe('Phase 2: Compact Boundary', () => {
  describe('Context', () => {
    it('CB-001: lastCompactBoundary should default to null', () => {
      expect(initialContext.lastCompactBoundary).toBeNull()
    })

    it('CB-002: machine should initialize with lastCompactBoundary null', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()
      const snapshot = actor.getSnapshot()
      expect(snapshot.context.lastCompactBoundary).toBeNull()
      actor.stop()
    })
  })

  describe('COMPACT_BOUNDARY event', () => {
    it('CB-003: should set lastCompactBoundary on COMPACT_BOUNDARY event from idle', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'COMPACT_BOUNDARY',
        preTokens: 120000,
        trigger: 'auto',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.lastCompactBoundary).not.toBeNull()
      expect(snapshot.context.lastCompactBoundary!.preTokens).toBe(120000)
      expect(snapshot.context.lastCompactBoundary!.trigger).toBe('auto')
      expect(snapshot.context.lastCompactBoundary!.timestamp).toBeGreaterThan(0)
      actor.stop()
    })

    it('CB-004: should update lastCompactBoundary on subsequent events', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'COMPACT_BOUNDARY',
        preTokens: 100000,
        trigger: 'manual',
      })

      const first = actor.getSnapshot().context.lastCompactBoundary!.timestamp

      // Small delay to ensure timestamp differs
      actor.send({
        type: 'COMPACT_BOUNDARY',
        preTokens: 80000,
        trigger: 'auto',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.lastCompactBoundary!.preTokens).toBe(80000)
      expect(snapshot.context.lastCompactBoundary!.trigger).toBe('auto')
      expect(snapshot.context.lastCompactBoundary!.timestamp).toBeGreaterThanOrEqual(first)
      actor.stop()
    })

    it('CB-005: should work from streaming state (root-level handler)', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Move to streaming state
      actor.send({ type: 'SEND', prompt: 'test' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })

      expect(actor.getSnapshot().value).toBe('streaming')

      // COMPACT_BOUNDARY should still work from streaming state
      actor.send({
        type: 'COMPACT_BOUNDARY',
        preTokens: 95000,
        trigger: 'auto',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.lastCompactBoundary).not.toBeNull()
      expect(snapshot.context.lastCompactBoundary!.preTokens).toBe(95000)
      actor.stop()
    })
  })
})
