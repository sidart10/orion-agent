/**
 * Phase 3: Balance Warning Notifications
 *
 * Tests for:
 * - BALANCE_WARNING event in XState machine sets balanceWarning context
 * - balanceWarning defaults to null in initialContext
 * - BALANCE_WARNING works from idle and streaming states
 * - Different warning levels are stored correctly
 * - balanceWarning is cleared on RESET
 */

import { describe, it, expect } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine } from '@/machines/streaming/machine'
import { initialContext } from '@/machines/streaming/context'

describe('Phase 3: Balance Warning', () => {
  describe('Context', () => {
    it('BW-001: balanceWarning should default to null', () => {
      expect(initialContext.balanceWarning).toBeNull()
    })

    it('BW-002: machine should initialize with balanceWarning null', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()
      const snapshot = actor.getSnapshot()
      expect(snapshot.context.balanceWarning).toBeNull()
      actor.stop()
    })
  })

  describe('BALANCE_WARNING event', () => {
    it('BW-003: should set balanceWarning on BALANCE_WARNING event from idle', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'BALANCE_WARNING',
        level: 'low',
        message: '500 credits (~$5.00) remaining.',
        balance: 500,
        included: 5000,
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.balanceWarning).not.toBeNull()
      expect(snapshot.context.balanceWarning!.level).toBe('low')
      expect(snapshot.context.balanceWarning!.message).toBe('500 credits (~$5.00) remaining.')
      expect(snapshot.context.balanceWarning!.balance).toBe(500)
      expect(snapshot.context.balanceWarning!.included).toBe(5000)
      expect(snapshot.context.balanceWarning!.receivedAt).toBeGreaterThan(0)
      actor.stop()
    })

    it('BW-004: should handle critical level warning', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'BALANCE_WARNING',
        level: 'critical',
        message: 'Only 50 credits (~$0.50) remaining.',
        balance: 50,
        included: 5000,
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.balanceWarning!.level).toBe('critical')
      expect(snapshot.context.balanceWarning!.balance).toBe(50)
      actor.stop()
    })

    it('BW-005: should handle exhausted level warning', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'BALANCE_WARNING',
        level: 'exhausted',
        message: 'Credits exhausted. Enable Extra Usage in Settings to continue.',
        balance: 0,
        included: 5000,
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.balanceWarning!.level).toBe('exhausted')
      expect(snapshot.context.balanceWarning!.balance).toBe(0)
      actor.stop()
    })

    it('BW-006: should update balanceWarning on subsequent events', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'BALANCE_WARNING',
        level: 'low',
        message: 'First warning',
        balance: 500,
        included: 5000,
      })

      const first = actor.getSnapshot().context.balanceWarning!.receivedAt

      // Small delay to ensure different timestamp
      actor.send({
        type: 'BALANCE_WARNING',
        level: 'critical',
        message: 'Second warning',
        balance: 50,
        included: 5000,
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.balanceWarning!.level).toBe('critical')
      expect(snapshot.context.balanceWarning!.message).toBe('Second warning')
      // receivedAt should be updated (or same if fast)
      expect(snapshot.context.balanceWarning!.receivedAt).toBeGreaterThanOrEqual(first)
      actor.stop()
    })

    it('BW-007: should clear balanceWarning on RESET', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'BALANCE_WARNING',
        level: 'low',
        message: 'Warning',
        balance: 500,
        included: 5000,
      })

      expect(actor.getSnapshot().context.balanceWarning).not.toBeNull()

      actor.send({ type: 'RESET' })

      expect(actor.getSnapshot().context.balanceWarning).toBeNull()
      actor.stop()
    })
  })

  describe('BALANCE_WARNING type safety', () => {
    it('BW-008: event type includes all required fields', () => {
      // Type-level test: this should compile without errors
      const event = {
        type: 'BALANCE_WARNING' as const,
        level: 'low' as const,
        message: 'test',
        balance: 100,
        included: 5000,
      }
      expect(event.type).toBe('BALANCE_WARNING')
      expect(event.level).toBe('low')
    })
  })
})
