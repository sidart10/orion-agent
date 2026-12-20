/**
 * Context Usage Bar - Machine Integration Tests
 * Phase 2.5A/B: COMPLETE event inputTokens + contextInputTokens context
 *
 * Test IDs: CTX-MACHINE-001 through CTX-MACHINE-012
 *
 * Tests that:
 * - COMPLETE event carries inputTokens to setSession
 * - contextInputTokens is tracked in machine context
 * - RESTORE_CONTEXT_TOKENS event restores context token count
 * - contextTokenBreakdown is populated from COMPLETE breakdown fields
 */

import { describe, it, expect } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine } from '@/machines/streaming/machine'
import { initialContext } from '@/machines/streaming/context'

describe('Context Usage Bar - Machine Integration', () => {
  describe('Initial context', () => {
    it('CTX-MACHINE-001: contextInputTokens should default to 0', () => {
      expect(initialContext.contextInputTokens).toBe(0)
    })

    it('CTX-MACHINE-001b: contextTokenBreakdown should default to null', () => {
      expect(initialContext.contextTokenBreakdown).toBeNull()
    })
  })

  describe('COMPLETE event with inputTokens', () => {
    it('CTX-MACHINE-002: should store inputTokens in contextInputTokens on COMPLETE', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Go through the full send -> stream_start -> complete cycle
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.01,
        tokenCount: 1500,
        inputTokens: 120000,
        durationMs: 2000,
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.contextInputTokens).toBe(120000)
      actor.stop()
    })

    it('CTX-MACHINE-003: should update contextInputTokens on subsequent COMPLETE', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // First turn
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.01,
        tokenCount: 1500,
        inputTokens: 50000,
        durationMs: 2000,
      })

      expect(actor.getSnapshot().context.contextInputTokens).toBe(50000)

      // Second turn (context grows)
      actor.send({ type: 'SEND', prompt: 'Tell me more' })
      actor.send({ type: 'STREAM_START', requestId: 'req-2', messageId: 'msg-2' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.02,
        tokenCount: 3000,
        inputTokens: 95000,
        durationMs: 3000,
      })

      expect(actor.getSnapshot().context.contextInputTokens).toBe(95000)
      actor.stop()
    })
  })

  describe('RESTORE_CONTEXT_TOKENS event', () => {
    it('CTX-MACHINE-004: should restore contextInputTokens from persisted data', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'RESTORE_CONTEXT_TOKENS', inputTokens: 145000 })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.contextInputTokens).toBe(145000)
      actor.stop()
    })

    it('CTX-MACHINE-005: should handle RESTORE_CONTEXT_TOKENS in idle state', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Should not throw - idle state accepts this event
      expect(() => {
        actor.send({ type: 'RESTORE_CONTEXT_TOKENS', inputTokens: 80000 })
      }).not.toThrow()

      // Machine should still be in idle
      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('idle')
      expect(snapshot.context.contextInputTokens).toBe(80000)
      actor.stop()
    })

    it('CTX-MACHINE-006: COMPLETE with 0 inputTokens should set contextInputTokens to 0', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // First: set a non-zero value via restore
      actor.send({ type: 'RESTORE_CONTEXT_TOKENS', inputTokens: 50000 })
      expect(actor.getSnapshot().context.contextInputTokens).toBe(50000)

      // Then: COMPLETE with 0 should reset it
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.01,
        tokenCount: 1500,
        inputTokens: 0,
        durationMs: 2000,
      })

      expect(actor.getSnapshot().context.contextInputTokens).toBe(0)
      actor.stop()
    })

    it('CTX-MACHINE-007: should preserve contextInputTokens across session lifecycle', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Simulate a complete turn
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.01,
        tokenCount: 1500,
        inputTokens: 85000,
        durationMs: 2000,
      })

      expect(actor.getSnapshot().context.contextInputTokens).toBe(85000)

      // Restore tokens (simulates reading persisted value after session switch)
      // Note: LOAD_MESSAGES does not clear contextInputTokens; the caller uses
      // RESTORE_CONTEXT_TOKENS to set the correct value for the loaded session.
      actor.send({ type: 'RESTORE_CONTEXT_TOKENS', inputTokens: 42000 })
      expect(actor.getSnapshot().context.contextInputTokens).toBe(42000)

      // A new COMPLETE should overwrite the restored value
      actor.send({ type: 'SEND', prompt: 'Follow up' })
      actor.send({ type: 'STREAM_START', requestId: 'req-2', messageId: 'msg-2' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.02,
        tokenCount: 3000,
        inputTokens: 95000,
        durationMs: 3000,
      })

      expect(actor.getSnapshot().context.contextInputTokens).toBe(95000)
      actor.stop()
    })
  })

  describe('contextTokenBreakdown from COMPLETE', () => {
    it('CTX-MACHINE-008: COMPLETE with breakdown fields should populate contextTokenBreakdown', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.03,
        tokenCount: 1500,
        inputTokens: 100000,
        durationMs: 2000,
        cacheReadTokens: 80000,
        cacheCreationTokens: 15000,
        uncachedInputTokens: 5000,
        outputTokens: 1200,
        model: 'claude-sonnet-4-5-20250929',
        systemPromptTokensEstimate: 18000,
      })

      const breakdown = actor.getSnapshot().context.contextTokenBreakdown
      expect(breakdown).not.toBeNull()
      expect(breakdown!.cacheReadTokens).toBe(80000)
      expect(breakdown!.cacheCreationTokens).toBe(15000)
      expect(breakdown!.uncachedInputTokens).toBe(5000)
      expect(breakdown!.outputTokens).toBe(1200)
      expect(breakdown!.costUsd).toBe(0.03)
      expect(breakdown!.model).toBe('claude-sonnet-4-5-20250929')
      expect(breakdown!.systemPromptTokensEstimate).toBe(18000)
      actor.stop()
    })

    it('CTX-MACHINE-009: COMPLETE without breakdown fields should set breakdown to null', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.01,
        tokenCount: 1500,
        inputTokens: 50000,
        durationMs: 2000,
        // No breakdown fields
      })

      expect(actor.getSnapshot().context.contextTokenBreakdown).toBeNull()
      actor.stop()
    })

    it('CTX-MACHINE-010: SET_CONTEXT_TOKENS should preserve existing breakdown', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // First: populate breakdown via COMPLETE
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.03,
        tokenCount: 1500,
        inputTokens: 100000,
        durationMs: 2000,
        cacheReadTokens: 80000,
        cacheCreationTokens: 15000,
        uncachedInputTokens: 5000,
        outputTokens: 1200,
      })

      expect(actor.getSnapshot().context.contextTokenBreakdown).not.toBeNull()

      // SET_CONTEXT_TOKENS updates the total but should NOT clear breakdown
      actor.send({ type: 'SET_CONTEXT_TOKENS', inputTokens: 110000 })

      expect(actor.getSnapshot().context.contextInputTokens).toBe(110000)
      // Breakdown from previous COMPLETE should still be there
      expect(actor.getSnapshot().context.contextTokenBreakdown).not.toBeNull()
      expect(actor.getSnapshot().context.contextTokenBreakdown!.cacheReadTokens).toBe(80000)
      actor.stop()
    })

    it('CTX-MACHINE-011: resetContext should clear breakdown to null', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Populate breakdown
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.03,
        tokenCount: 1500,
        inputTokens: 100000,
        durationMs: 2000,
        cacheReadTokens: 80000,
        cacheCreationTokens: 15000,
        uncachedInputTokens: 5000,
        outputTokens: 1200,
      })

      expect(actor.getSnapshot().context.contextTokenBreakdown).not.toBeNull()

      // RESET clears everything
      actor.send({ type: 'RESET' })
      expect(actor.getSnapshot().context.contextTokenBreakdown).toBeNull()
      actor.stop()
    })

    it('CTX-MACHINE-012: breakdown should update on subsequent COMPLETE', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // First turn
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req-1', messageId: 'msg-1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.01,
        tokenCount: 1500,
        inputTokens: 50000,
        durationMs: 2000,
        cacheReadTokens: 40000,
        cacheCreationTokens: 8000,
        uncachedInputTokens: 2000,
        outputTokens: 500,
      })

      expect(actor.getSnapshot().context.contextTokenBreakdown!.cacheReadTokens).toBe(40000)

      // Second turn - context grows
      actor.send({ type: 'SEND', prompt: 'More' })
      actor.send({ type: 'STREAM_START', requestId: 'req-2', messageId: 'msg-2' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess-1',
        costUsd: 0.05,
        tokenCount: 3000,
        inputTokens: 95000,
        durationMs: 3000,
        cacheReadTokens: 85000,
        cacheCreationTokens: 5000,
        uncachedInputTokens: 5000,
        outputTokens: 2000,
      })

      const breakdown = actor.getSnapshot().context.contextTokenBreakdown!
      expect(breakdown.cacheReadTokens).toBe(85000)
      expect(breakdown.cacheCreationTokens).toBe(5000)
      expect(breakdown.uncachedInputTokens).toBe(5000)
      expect(breakdown.outputTokens).toBe(2000)
      expect(breakdown.costUsd).toBe(0.05)
      actor.stop()
    })
  })
})
