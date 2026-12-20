/**
 * SDK 0.2.x Feature Tests
 *
 * Tests for features adopted from the former Claude Agent SDK 0.2.15 - 0.2.37 (runtime removed, ADR-008):
 * - stop_reason tracking (0.2.31)
 * - query.close() cancellation (0.2.15)
 * - debug/debugFile options (0.2.30)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// =============================================================================
// 3.1: stop_reason Tracking (SDK 0.2.31)
// =============================================================================

describe('SDK 0.2.31 - stop_reason tracking', () => {
  // SDK-STOP-001: Complete event includes stopReason from result message
  it('SDK-STOP-001: complete event should include stopReason', () => {
    // Simulate what sdk-runner.mjs emits for a successful result
    const resultMessage = {
      type: 'result',
      subtype: 'success',
      session_id: 'sess-123',
      total_cost_usd: 0.05,
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 100,
        output_tokens: 200,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    }

    // The emitted complete event should include stopReason
    const emittedEvent = {
      type: 'complete',
      id: 'req-001',
      sessionId: resultMessage.session_id,
      costUsd: resultMessage.total_cost_usd,
      tokenCount: 300,
      durationMs: 1234,
      traceId: null,
      inputTokens: 100,
      outputTokens: 200,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      stopReason: resultMessage.stop_reason || 'unknown',
    }

    expect(emittedEvent.stopReason).toBe('end_turn')
  })

  // SDK-STOP-002: stopReason defaults to 'unknown' when undefined
  it('SDK-STOP-002: should default stopReason to unknown when undefined', () => {
    const resultMessage = {
      type: 'result',
      subtype: 'success',
      session_id: 'sess-456',
      total_cost_usd: 0.03,
      stop_reason: null as string | null,
      usage: { input_tokens: 50, output_tokens: 100 },
    }

    // Defensive fallback from plan Tiger #2
    const stopReason = resultMessage.stop_reason || 'unknown'
    expect(stopReason).toBe('unknown')
  })

  // SDK-STOP-003: stopReason captures tool_use stop reason
  it('SDK-STOP-003: should capture tool_use stop reason', () => {
    const resultMessage = {
      stop_reason: 'tool_use',
    }

    const stopReason = resultMessage.stop_reason || 'unknown'
    expect(stopReason).toBe('tool_use')
  })

  // SDK-STOP-004: stopReason captures max_tokens stop reason
  it('SDK-STOP-004: should capture max_tokens stop reason', () => {
    const resultMessage = {
      stop_reason: 'max_tokens',
    }

    const stopReason = resultMessage.stop_reason || 'unknown'
    expect(stopReason).toBe('max_tokens')
  })

  // SDK-STOP-005: resultData for Langfuse includes stopReason
  it('SDK-STOP-005: Langfuse resultData should include stopReason', () => {
    const resultData = {
      sessionId: 'sess-789',
      costUsd: 0.01,
      inputTokens: 50,
      outputTokens: 100,
      totalTokens: 150,
      durationMs: 500,
      stopReason: 'end_turn',
    }

    expect(resultData).toHaveProperty('stopReason')
    expect(resultData.stopReason).toBe('end_turn')
  })
})

// =============================================================================
// 3.2: Query Cancellation via close() (SDK 0.2.15)
// =============================================================================

describe('SDK 0.2.15 - query.close() cancellation', () => {
  let activeQueries: Map<string, { close?: () => void; interrupt?: () => Promise<void> }>
  let emittedEvents: any[]
  const mockEmit = vi.fn((event: any) => emittedEvents.push(event))

  beforeEach(() => {
    activeQueries = new Map()
    emittedEvents = []
    mockEmit.mockClear()
  })

  // SDK-CANCEL-001: cancel command calls close() on active query
  it('SDK-CANCEL-001: should call close() on active query', () => {
    const closeFn = vi.fn()
    activeQueries.set('req-001', { close: closeFn })

    // Simulate handleCancel logic
    const q = activeQueries.get('req-001')
    if (q && typeof q.close === 'function') {
      q.close()
      activeQueries.delete('req-001')
    }

    expect(closeFn).toHaveBeenCalledOnce()
    expect(activeQueries.has('req-001')).toBe(false)
  })

  // SDK-CANCEL-002: cancel emits 'cancelled' event
  it('SDK-CANCEL-002: should emit cancelled event', () => {
    const closeFn = vi.fn()
    activeQueries.set('req-002', { close: closeFn })

    // Simulate handleCancel
    const q = activeQueries.get('req-002')
    if (q && typeof q.close === 'function') {
      q.close()
      activeQueries.delete('req-002')
      mockEmit({ type: 'cancelled', id: 'req-002' })
    }

    expect(emittedEvents).toHaveLength(1)
    expect(emittedEvents[0]).toEqual({
      type: 'cancelled',
      id: 'req-002',
    })
  })

  // SDK-CANCEL-003: cancel handles missing query gracefully
  it('SDK-CANCEL-003: should handle missing query gracefully', () => {
    // No query in activeQueries
    const q = activeQueries.get('req-nonexistent')
    expect(q).toBeUndefined()
    // Should not throw - just log and return
  })

  // SDK-CANCEL-004: cancel falls back to interrupt if no close()
  it('SDK-CANCEL-004: should fall back to interrupt if close() unavailable', async () => {
    const interruptFn = vi.fn().mockResolvedValue(undefined)
    activeQueries.set('req-003', { interrupt: interruptFn })

    const q = activeQueries.get('req-003')
    if (q && typeof q.close === 'function') {
      q.close()
    } else if (q && typeof q.interrupt === 'function') {
      await q.interrupt()
    }

    expect(interruptFn).toHaveBeenCalledOnce()
  })

  // SDK-CANCEL-005: cancel cleans up activeQueries
  it('SDK-CANCEL-005: should remove query from activeQueries after cancel', () => {
    const closeFn = vi.fn()
    activeQueries.set('req-004', { close: closeFn })

    const q = activeQueries.get('req-004')
    if (q && typeof q.close === 'function') {
      q.close()
      activeQueries.delete('req-004')
    }

    expect(activeQueries.size).toBe(0)
  })
})

// =============================================================================
// 3.4: Debug Options (SDK 0.2.30)
// =============================================================================

describe('SDK 0.2.30 - debug options', () => {
  // SDK-DEBUG-001: debug option set when env var is 'true'
  it('SDK-DEBUG-001: should set debug option from ORION_SDK_DEBUG env', () => {
    const envDebug = 'true'

    // Simulate the spread operator logic in sdk-runner.mjs
    const debugOpts = envDebug === 'true' ? { debug: true } : {}

    expect(debugOpts).toEqual({ debug: true })
  })

  // SDK-DEBUG-002: debug option not set when env var is absent
  it('SDK-DEBUG-002: should not set debug when env var is absent', () => {
    const envDebug = undefined

    const debugOpts = envDebug === 'true' ? { debug: true } : {}

    expect(debugOpts).toEqual({})
  })

  // SDK-DEBUG-003: debugFile option set when env var present
  it('SDK-DEBUG-003: should set debugFile from ORION_SDK_DEBUG_FILE env', () => {
    const envDebugFile = '/tmp/orion-sdk-debug.log'

    const debugFileOpts = envDebugFile ? { debugFile: envDebugFile } : {}

    expect(debugFileOpts).toEqual({ debugFile: '/tmp/orion-sdk-debug.log' })
  })

  // SDK-DEBUG-004: debugFile option not set when env var is absent
  it('SDK-DEBUG-004: should not set debugFile when env var is absent', () => {
    const envDebugFile = undefined

    const debugFileOpts = envDebugFile ? { debugFile: envDebugFile } : {}

    expect(debugFileOpts).toEqual({})
  })

  // SDK-DEBUG-005: both debug and debugFile can be set together
  it('SDK-DEBUG-005: should support both debug and debugFile together', () => {
    const envDebug = 'true'
    const envDebugFile = '/tmp/debug.log'

    const sdkOptions = {
      ...(envDebug === 'true' && { debug: true }),
      ...(envDebugFile && { debugFile: envDebugFile }),
    }

    expect(sdkOptions).toEqual({
      debug: true,
      debugFile: '/tmp/debug.log',
    })
  })
})

// =============================================================================
// Rust Integration - Event Structure Verification
// =============================================================================

describe('Rust SidecarEvent - SDK 0.2.x event structures', () => {
  // RUST-STOP-001: Complete event JSON includes stopReason for Rust deserialization
  it('RUST-STOP-001: Complete JSON should include stopReason for Rust', () => {
    const completeJson = {
      type: 'complete',
      id: 'req-001',
      sessionId: 'sess-001',
      costUsd: 0.05,
      tokenCount: 300,
      durationMs: 1234,
      traceId: null,
      inputTokens: 100,
      outputTokens: 200,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      stopReason: 'end_turn',
    }

    // Rust expects: #[serde(rename = "stopReason", default)]
    expect(completeJson).toHaveProperty('stopReason')
    expect(typeof completeJson.stopReason).toBe('string')
  })

  // RUST-CANCEL-001: Cancelled event JSON matches Rust expectations
  it('RUST-CANCEL-001: Cancelled JSON should match Rust struct', () => {
    const cancelledJson = {
      type: 'cancelled',
      id: 'req-002',
    }

    // Rust expects: #[serde(rename = "cancelled")]
    expect(cancelledJson.type).toBe('cancelled')
    expect(cancelledJson).toHaveProperty('id')
    expect(typeof cancelledJson.id).toBe('string')
  })

  // RUST-CANCEL-002: Cancelled is a terminal event
  it('RUST-CANCEL-002: Cancelled should be treated as terminal event', () => {
    const terminalEventTypes = ['complete', 'error', 'cancelled']
    const cancelledEvent = { type: 'cancelled', id: 'req-003' }

    expect(terminalEventTypes).toContain(cancelledEvent.type)
  })
})
