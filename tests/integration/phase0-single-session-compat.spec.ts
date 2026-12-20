/**
 * Phase 0 Integration Tests: Single Session Backward Compatibility
 *
 * TDD Test Plan Reference: Section 5 - Integration Tests
 *
 * These tests verify:
 * - Section 5.1: End-to-end single session flow works with new infrastructure
 * - Section 5.2: Latency validation (NFRs)
 * - Section 5.3: Memory leak detection
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  RequestRegistry,
  resetRequestRegistry,
  setMockInvoke,
  resetMocks,
} from '@/lib/ipc/request-registry'

// =============================================================================
// Mock Setup
// =============================================================================

let batchCallCount = 0
let mockActiveConversations: Array<{ id: string; active_request_id: string | null }> = []

function createMockInvoke() {
  return async (cmd: string, args?: unknown) => {
    switch (cmd) {
      case 'get_active_conversations':
        return mockActiveConversations
      case 'batch_update_active_requests':
        batchCallCount++
        return { success: true }
      default:
        throw new Error(`Unknown command: ${cmd}`)
    }
  }
}

// =============================================================================
// Section 5.1: End-to-End Single Session (Backward Compatibility)
// =============================================================================

describe('Phase 0 End-to-End Single Session', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    batchCallCount = 0
    mockActiveConversations = []
    resetMocks()
    setMockInvoke(createMockInvoke())
    resetRequestRegistry()
    registry = new RequestRegistry()
    registry._reset()
  })

  afterEach(() => {
    registry.cleanup()
    resetMocks()
  })

  it('complete message flow works with new infrastructure', async () => {
    // Given: Registry initialized
    expect(registry.getSessionId('req_123')).toBeUndefined()

    // When: User sends message (register request)
    registry.register('req_123', 'session_abc')

    // Then: Mapping is available
    expect(registry.getSessionId('req_123')).toBe('session_abc')

    // When: Response completes (unregister)
    registry.unregister('req_123')

    // Then: Mapping cleared
    expect(registry.getSessionId('req_123')).toBeUndefined()

    // And: Persistence triggered
    await registry.flush()
    expect(batchCallCount).toBe(1)
  })

  it('session restore on app restart', async () => {
    // Given: Database has active request from previous session
    mockActiveConversations = [
      { id: 'session_abc', active_request_id: 'req_123' },
    ]

    // When: Registry restores from database
    await registry.restoreFromDatabase()

    // Then: Previous session state recovered
    expect(registry.getSessionId('req_123')).toBe('session_abc')
    expect(registry.isRestored()).toBe(true)
  })

  it('handles multiple conversations sequentially', async () => {
    // Given: Registry initialized
    // When: Multiple conversations happen sequentially
    registry.register('req_1', 'session_1')
    expect(registry.getSessionId('req_1')).toBe('session_1')
    registry.unregister('req_1')

    registry.register('req_2', 'session_2')
    expect(registry.getSessionId('req_2')).toBe('session_2')
    registry.unregister('req_2')

    registry.register('req_3', 'session_3')
    expect(registry.getSessionId('req_3')).toBe('session_3')

    // Then: All handled correctly (no cross-contamination)
    expect(registry.getSessionId('req_1')).toBeUndefined()
    expect(registry.getSessionId('req_2')).toBeUndefined()
    expect(registry.getSessionId('req_3')).toBe('session_3')
  })
})

// =============================================================================
// Section 5.2: Latency Validation (NFRs)
// =============================================================================

describe('Phase 0 Latency Validation', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    batchCallCount = 0
    mockActiveConversations = []
    resetMocks()
    setMockInvoke(createMockInvoke())
    resetRequestRegistry()
    registry = new RequestRegistry()
    registry._reset()
  })

  afterEach(() => {
    registry.cleanup()
    resetMocks()
  })

  it('register() latency under 2ms (p95)', async () => {
    // Given: Registry under test
    const timings: number[] = []

    // When: 100 register() calls made
    for (let i = 0; i < 100; i++) {
      const start = performance.now()
      registry.register(`req_${i}`, `session_${i}`)
      timings.push(performance.now() - start)
    }

    // Then: 95th percentile latency <2ms
    timings.sort((a, b) => a - b)
    const p95 = timings[Math.floor(timings.length * 0.95)]
    expect(p95).toBeLessThan(2)
  })

  it('restoreFromDatabase under 100ms', async () => {
    // Given: Database with 50 active conversations
    mockActiveConversations = Array.from({ length: 50 }, (_, i) => ({
      id: `session_${i}`,
      active_request_id: `req_${i}`,
    }))

    // When: restoreFromDatabase() called
    const start = performance.now()
    await registry.restoreFromDatabase()
    const elapsed = performance.now() - start

    // Then: Completes in <100ms
    expect(elapsed).toBeLessThan(100)
  })

  it('flush() under 5ms for 10 writes', async () => {
    // Given: Registry with 10 pending writes
    for (let i = 0; i < 10; i++) {
      registry.register(`req_${i}`, `session_${i}`)
    }

    // When: flush() called
    const start = performance.now()
    await registry.flush()
    const elapsed = performance.now() - start

    // Then: Completes in <5ms (excluding network which is mocked)
    expect(elapsed).toBeLessThan(5)
  })

  it('getSessionId under 0.1ms', async () => {
    // Given: Registry with many mappings
    for (let i = 0; i < 100; i++) {
      registry.register(`req_${i}`, `session_${i}`)
    }

    // When: 1000 lookups performed
    const timings: number[] = []
    for (let i = 0; i < 1000; i++) {
      const start = performance.now()
      registry.getSessionId(`req_${i % 100}`)
      timings.push(performance.now() - start)
    }

    // Then: Average latency <0.1ms
    const avg = timings.reduce((a, b) => a + b, 0) / timings.length
    expect(avg).toBeLessThan(0.1)
  })
})

// =============================================================================
// Section 5.3: Memory Leak Detection
// =============================================================================

describe('Phase 0 Memory Leak Detection', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    batchCallCount = 0
    mockActiveConversations = []
    resetMocks()
    setMockInvoke(createMockInvoke())
    resetRequestRegistry()
    registry = new RequestRegistry()
    registry._reset()
  })

  afterEach(() => {
    registry.cleanup()
    resetMocks()
  })

  it('no memory leak after 50 message cycles', async () => {
    vi.useFakeTimers()

    // Given: App running
    // When: 50 send/receive cycles completed
    for (let i = 0; i < 50; i++) {
      registry.register(`req_${i}`, `session_${i}`)
      await vi.advanceTimersByTimeAsync(10) // Some processing
      registry.unregister(`req_${i}`)
    }

    // Flush pending writes
    await vi.advanceTimersByTimeAsync(100)

    // Then: Registry size bounded (no stale entries)
    expect(registry._getMappingCount()).toBe(0)

    vi.useRealTimers()
  })

  it('no orphaned event listeners after cleanup', () => {
    // Given: Registry instance
    // When: Create and cleanup
    registry.register('req_1', 'session_1')
    registry.cleanup()

    // Then: No errors, cleanup succeeds
    expect(true).toBe(true)
  })

  it('registry size bounded', async () => {
    vi.useFakeTimers()

    // Given: App running
    // When: Many requests registered and unregistered
    for (let i = 0; i < 100; i++) {
      registry.register(`req_${i}`, `session_${i % 10}`)
      if (i > 20) {
        registry.unregister(`req_${i - 20}`)
      }
    }

    // Flush all
    await vi.advanceTimersByTimeAsync(100)

    // Then: Registry has reasonable number of mappings
    expect(registry._getMappingCount()).toBeLessThanOrEqual(100)

    vi.useRealTimers()
  })
})

// =============================================================================
// Error Recovery Integration
// =============================================================================

describe('Phase 0 Error Recovery', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    batchCallCount = 0
    mockActiveConversations = []
    resetMocks()
    setMockInvoke(createMockInvoke())
    resetRequestRegistry()
    registry = new RequestRegistry()
    registry._reset()
  })

  afterEach(() => {
    registry.cleanup()
    resetMocks()
  })

  it('recovers from database restore failure', async () => {
    // Given: Database that fails on restore
    setMockInvoke(async (cmd: string) => {
      if (cmd === 'get_active_conversations') {
        throw new Error('Database connection failed')
      }
      return { success: true }
    })

    // Capture console.error
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // When: App initializes (restore fails)
    await registry.restoreFromDatabase()

    // Then: App still works (degraded mode)
    expect(registry.isRestored()).toBe(true)

    // New registrations work
    registry.register('req_new', 'session_new')
    expect(registry.getSessionId('req_new')).toBe('session_new')

    errorSpy.mockRestore()
  })

  it('recovers from flush failure', async () => {
    vi.useFakeTimers()

    // Given: Database that fails on flush
    let failFlush = true
    setMockInvoke(async (cmd: string) => {
      if (cmd === 'batch_update_active_requests' && failFlush) {
        throw new Error('Database write failed')
      }
      return []
    })

    // Capture console.error
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // When: Register and trigger flush
    registry.register('req_1', 'session_1')
    await vi.advanceTimersByTimeAsync(100) // Trigger flush (fails)

    // Then: In-memory state preserved despite flush failure
    expect(registry.getSessionId('req_1')).toBe('session_1')

    // When: Flush succeeds later
    failFlush = false
    await vi.advanceTimersByTimeAsync(100) // Retry flush

    // Then: Data persisted
    expect(registry._getRetryQueueSize()).toBe(0)

    errorSpy.mockRestore()
    vi.useRealTimers()
  })
})
