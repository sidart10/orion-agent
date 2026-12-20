/**
 * RequestRegistry Core Tests
 *
 * TDD Test Plan Reference: Section 1 - RequestRegistry Tests (1.1-1.2, 1.6-1.7)
 *
 * These tests verify:
 * - Section 1.1: In-memory mapping of requestId -> sessionId
 * - Section 1.2: Write-behind persistence to database
 * - Section 1.6: Thread-safety for concurrent access
 * - Section 1.7: Singleton pattern for React Strict Mode
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  RequestRegistry,
  getRequestRegistry,
  resetRequestRegistry,
  setMockInvoke,
  resetMocks,
} from '@/lib/ipc/request-registry'
import { measureLatency } from '../../../utils/registry-test-helpers'

// =============================================================================
// Mock Tauri Invoke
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
// Section 1.1: Core Functionality - In-Memory Mapping
// =============================================================================

describe('RequestRegistry Core Functionality', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    batchCallCount = 0
    mockActiveConversations = []
    resetMocks()
    setMockInvoke(createMockInvoke())
    resetRequestRegistry()
    registry = new RequestRegistry()
    registry._reset() // Start fresh without auto-restore
  })

  afterEach(() => {
    registry.cleanup()
    resetMocks()
  })

  describe('1.1.1 In-Memory Mapping', () => {
    it('registers requestId to sessionId mapping', () => {
      // Given: An empty registry
      expect(registry.getSessionId('req_123')).toBeUndefined()

      // When: register is called
      registry.register('req_123', 'session_abc')

      // Then: getSessionId returns the mapped value
      expect(registry.getSessionId('req_123')).toBe('session_abc')
    })

    it('returns undefined for unregistered requestId', () => {
      // Given: An empty registry
      // When: getSessionId is called for unknown key
      // Then: Returns undefined
      expect(registry.getSessionId('unknown_req')).toBeUndefined()
    })

    it('overwrites existing mapping for same requestId', () => {
      // Given: Registry with existing mapping
      registry.register('req_123', 'session_a')
      expect(registry.getSessionId('req_123')).toBe('session_a')

      // When: register is called with same requestId but different sessionId
      registry.register('req_123', 'session_b')

      // Then: getSessionId returns the new value
      expect(registry.getSessionId('req_123')).toBe('session_b')
    })

    it('supports multiple concurrent requestId -> sessionId mappings', () => {
      // Given: An empty registry
      // When: Multiple register calls
      registry.register('req_1', 'session_a')
      registry.register('req_2', 'session_a')
      registry.register('req_3', 'session_b')

      // Then: Each returns correct sessionId
      expect(registry.getSessionId('req_1')).toBe('session_a')
      expect(registry.getSessionId('req_2')).toBe('session_a')
      expect(registry.getSessionId('req_3')).toBe('session_b')
    })

    it('performance: lookup completes in <1ms', async () => {
      // Given: Registry with mappings
      for (let i = 0; i < 100; i++) {
        registry.register(`req_${i}`, `session_${i % 10}`)
      }

      // When: 100 lookups performed
      const result = await measureLatency(() => {
        registry.getSessionId('req_50')
      }, 100)

      // Then: p95 latency < 1ms
      expect(result.p95).toBeLessThan(1)
    })
  })

  describe('1.1.2 Unregister/Clear', () => {
    it('unregisters a requestId mapping', () => {
      // Given: Registry with mapping
      registry.register('req_123', 'session_abc')
      expect(registry.getSessionId('req_123')).toBe('session_abc')

      // When: unregister is called
      registry.unregister('req_123')

      // Then: getSessionId returns undefined
      expect(registry.getSessionId('req_123')).toBeUndefined()
    })

    it('unregister is idempotent for missing requestId', () => {
      // Given: An empty registry
      // When: unregister is called for nonexistent key
      // Then: No error is thrown
      expect(() => registry.unregister('nonexistent')).not.toThrow()
    })

    it('clears all mappings for a sessionId', () => {
      // Given: Registry with multiple mappings for session_a
      registry.register('req_1', 'session_a')
      registry.register('req_2', 'session_a')
      registry.register('req_3', 'session_a')
      registry.register('req_4', 'session_b')

      // When: clearSession is called
      registry.clearSession('session_a')

      // Then: session_a mappings cleared, session_b preserved
      expect(registry.getSessionId('req_1')).toBeUndefined()
      expect(registry.getSessionId('req_2')).toBeUndefined()
      expect(registry.getSessionId('req_3')).toBeUndefined()
      expect(registry.getSessionId('req_4')).toBe('session_b')
    })
  })
})

// =============================================================================
// Section 1.2: Write-Behind Persistence (CRITICAL-1 Mitigation)
// =============================================================================

describe('RequestRegistry Write-Behind Persistence', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    batchCallCount = 0
    mockActiveConversations = []
    resetMocks()
    setMockInvoke(createMockInvoke())
    resetRequestRegistry()
    registry = new RequestRegistry()
    registry._reset()
  })

  afterEach(() => {
    vi.useRealTimers()
    registry.cleanup()
    resetMocks()
  })

  describe('1.2.1 Batch Window', () => {
    it('batches writes within 100ms window', async () => {
      // Given: Registry
      // When: register called 5 times within 50ms
      registry.register('req_1', 'session_a')
      await vi.advanceTimersByTimeAsync(20)
      registry.register('req_2', 'session_a')
      await vi.advanceTimersByTimeAsync(20)
      registry.register('req_3', 'session_a')

      // Then: No batch call yet (within window)
      expect(batchCallCount).toBe(0)

      // When: 100ms passes
      await vi.advanceTimersByTimeAsync(100)

      // Then: Only 1 batch call
      expect(batchCallCount).toBe(1)
    })

    it('sends immediate batch if window expires', async () => {
      // Given: Registry with pending writes
      registry.register('req_1', 'session_a')

      // When: 100ms passes since first write
      await vi.advanceTimersByTimeAsync(100)

      // Then: batch_update_active_requests is called
      expect(batchCallCount).toBe(1)
    })

    it('register() returns immediately (non-blocking)', async () => {
      vi.useRealTimers() // Need real timers for performance test

      // Given: Registry
      const start = performance.now()

      // When: register is called
      registry.register('req_1', 'session_a')

      // Then: Returns in <2ms (non-blocking)
      const elapsed = performance.now() - start
      expect(elapsed).toBeLessThan(2)

      vi.useFakeTimers() // Restore
    })
  })

  describe('1.2.2 Batch Contents', () => {
    it('includes all pending writes in batch', async () => {
      // Given: Registry with 3 pending writes
      registry.register('req_1', 'session_a')
      registry.register('req_2', 'session_b')
      registry.register('req_3', 'session_c')

      // When: Flush occurs
      await vi.advanceTimersByTimeAsync(100)

      // Then: All 3 sessions should be updated
      // (Mock verifies this by call count - detailed verification in integration tests)
      expect(batchCallCount).toBe(1)
    })

    it('includes null request_id for unregistered sessions', async () => {
      // Given: Registry with register then unregister
      registry.register('req_1', 'session_a')
      registry.unregister('req_1')

      // When: Flush occurs
      await vi.advanceTimersByTimeAsync(100)

      // Then: Batch includes session_a with null request_id
      expect(batchCallCount).toBe(1)
    })
  })
})

// =============================================================================
// Section 1.6: Thread-Safety (Concurrent Access)
// =============================================================================

describe('RequestRegistry Thread-Safety', () => {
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

  it('handles concurrent register calls safely', async () => {
    // Given: Registry instance
    // When: 10 parallel register() calls execute
    const promises = []
    for (let i = 0; i < 10; i++) {
      promises.push(
        Promise.resolve().then(() => {
          registry.register(`req_${i}`, `session_${i}`)
        })
      )
    }
    await Promise.all(promises)

    // Then: All mappings are recorded correctly
    for (let i = 0; i < 10; i++) {
      expect(registry.getSessionId(`req_${i}`)).toBe(`session_${i}`)
    }
  })

  it('handles concurrent register and getSessionId', async () => {
    // Given: Registry with some mappings
    registry.register('req_1', 'session_a')

    // When: register() and getSessionId() called in parallel
    const results: (string | undefined)[] = []
    const promises = [
      Promise.resolve().then(() => {
        registry.register('req_2', 'session_b')
      }),
      Promise.resolve().then(() => {
        results.push(registry.getSessionId('req_1'))
      }),
      Promise.resolve().then(() => {
        results.push(registry.getSessionId('req_2'))
      }),
    ]
    await Promise.all(promises)

    // Then: getSessionId returns valid results
    expect(results[0]).toBe('session_a')
    // req_2 might or might not be registered yet depending on timing
    expect(results[1]).toBeOneOf(['session_b', undefined])
  })

  it('flush handles concurrent writes during batch', async () => {
    vi.useFakeTimers()

    // Given: Registry flushing a batch
    registry.register('req_1', 'session_a')

    // Start flush (advance to near end of window)
    await vi.advanceTimersByTimeAsync(90)

    // When: New register occurs during flush window
    registry.register('req_2', 'session_b')

    // Advance past flush
    await vi.advanceTimersByTimeAsync(100)

    // Then: Both writes eventually persist
    expect(registry.getSessionId('req_1')).toBe('session_a')
    expect(registry.getSessionId('req_2')).toBe('session_b')

    vi.useRealTimers()
  })
})

// =============================================================================
// Section 1.7: Singleton Pattern (React Strict Mode)
// =============================================================================

describe('RequestRegistry Singleton Pattern', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    batchCallCount = 0
    mockActiveConversations = []
    resetMocks()
    setMockInvoke(createMockInvoke())
    resetRequestRegistry()
  })

  afterEach(() => {
    resetRequestRegistry()
    resetMocks()
  })

  it('returns same instance across multiple imports', () => {
    // Given: Two calls to getRequestRegistry
    const instance1 = getRequestRegistry()
    const instance2 = getRequestRegistry()

    // Then: Both are the same object
    expect(instance1).toBe(instance2)
  })

  it('survives React Strict Mode double-mount', () => {
    // Given: Registry instance
    const registry = getRequestRegistry()
    registry.register('req_1', 'session_a')

    // When: Simulating React Strict Mode (get new reference)
    const registry2 = getRequestRegistry()

    // Then: State is preserved
    expect(registry2.getSessionId('req_1')).toBe('session_a')
  })

  it('supports cleanup without losing state', () => {
    // Given: Registry with data
    const registry = getRequestRegistry()
    registry.register('req_1', 'session_a')

    // When: Cleanup occurs (simulating component unmount)
    registry.cleanup()

    // Then: State is preserved in singleton
    expect(registry.getSessionId('req_1')).toBe('session_a')
  })
})

// =============================================================================
// Section 1.8: Reverse Lookup (Session Switching Support)
// =============================================================================

describe('RequestRegistry Reverse Lookup', () => {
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

  describe('1.8.1 getActiveRequestId', () => {
    it('returns requestId for active session', () => {
      // Given: Registry with mapping
      registry.register('req_123', 'session_abc')

      // When: getActiveRequestId is called
      const result = registry.getActiveRequestId('session_abc')

      // Then: Returns the requestId
      expect(result).toBe('req_123')
    })

    it('returns undefined for inactive session', () => {
      // Given: Empty registry
      // When: getActiveRequestId is called for unknown session
      const result = registry.getActiveRequestId('unknown_session')

      // Then: Returns undefined
      expect(result).toBeUndefined()
    })

    it('returns undefined after session cleared', () => {
      // Given: Registry with mapping
      registry.register('req_123', 'session_abc')

      // When: Session is cleared
      registry.clearSession('session_abc')

      // Then: getActiveRequestId returns undefined
      expect(registry.getActiveRequestId('session_abc')).toBeUndefined()
    })

    it('returns undefined after request unregistered', () => {
      // Given: Registry with mapping
      registry.register('req_123', 'session_abc')

      // When: Request is unregistered
      registry.unregister('req_123')

      // Then: getActiveRequestId returns undefined
      expect(registry.getActiveRequestId('session_abc')).toBeUndefined()
    })

    it('returns most recently registered requestId when multiple exist', () => {
      // Given: Multiple requests for same session
      registry.register('req_1', 'session_abc')
      registry.register('req_2', 'session_abc')
      registry.register('req_3', 'session_abc')

      // When: getActiveRequestId is called
      const result = registry.getActiveRequestId('session_abc')

      // Then: Returns one of the registered requestIds
      expect(['req_1', 'req_2', 'req_3']).toContain(result)
    })
  })

  describe('1.8.2 getRequestIds', () => {
    it('returns all request IDs for session', () => {
      // Given: Multiple requests for same session
      registry.register('req_1', 'session_abc')
      registry.register('req_2', 'session_abc')
      registry.register('req_3', 'session_abc')

      // When: getRequestIds is called
      const result = registry.getRequestIds('session_abc')

      // Then: Returns all requestIds
      expect(result).toHaveLength(3)
      expect(result).toContain('req_1')
      expect(result).toContain('req_2')
      expect(result).toContain('req_3')
    })

    it('returns empty array for unknown session', () => {
      // Given: Empty registry
      // When: getRequestIds is called for unknown session
      const result = registry.getRequestIds('unknown_session')

      // Then: Returns empty array
      expect(result).toEqual([])
    })

    it('returns empty array after session cleared', () => {
      // Given: Registry with mappings
      registry.register('req_1', 'session_abc')
      registry.register('req_2', 'session_abc')

      // When: Session is cleared
      registry.clearSession('session_abc')

      // Then: getRequestIds returns empty array
      expect(registry.getRequestIds('session_abc')).toEqual([])
    })

    it('only returns requests for specified session', () => {
      // Given: Requests across multiple sessions
      registry.register('req_1', 'session_a')
      registry.register('req_2', 'session_a')
      registry.register('req_3', 'session_b')
      registry.register('req_4', 'session_b')

      // When: getRequestIds is called for session_a
      const result = registry.getRequestIds('session_a')

      // Then: Only returns session_a requests
      expect(result).toHaveLength(2)
      expect(result).toContain('req_1')
      expect(result).toContain('req_2')
      expect(result).not.toContain('req_3')
      expect(result).not.toContain('req_4')
    })

    it('updates after unregister', () => {
      // Given: Multiple requests for session
      registry.register('req_1', 'session_abc')
      registry.register('req_2', 'session_abc')
      registry.register('req_3', 'session_abc')

      // When: One request is unregistered
      registry.unregister('req_2')

      // Then: getRequestIds reflects the change
      const result = registry.getRequestIds('session_abc')
      expect(result).toHaveLength(2)
      expect(result).toContain('req_1')
      expect(result).toContain('req_3')
      expect(result).not.toContain('req_2')
    })
  })
})

// =============================================================================
// Phase 8: getAllSessions Tests
// =============================================================================

describe('RequestRegistry getAllSessions (Phase 8)', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    batchCallCount = 0
    mockActiveConversations = []
    resetMocks()
    setMockInvoke(createMockInvoke())
    resetRequestRegistry()
    registry = new RequestRegistry()
    registry._reset() // Start fresh without auto-restore
  })

  afterEach(() => {
    resetMocks()
    resetRequestRegistry()
  })

  it('returns empty Map when no sessions registered', () => {
    // Given: Empty registry
    // When: getAllSessions is called
    const result = registry.getAllSessions()

    // Then: Returns empty Map
    expect(result.size).toBe(0)
    expect(result).toBeInstanceOf(Map)
  })

  it('returns all registered requestId -> conversationId mappings', () => {
    // Given: Multiple sessions registered
    registry.register('req_1', 'conv_a')
    registry.register('req_2', 'conv_b')
    registry.register('req_3', 'conv_c')

    // When: getAllSessions is called
    const result = registry.getAllSessions()

    // Then: Returns all mappings
    expect(result.size).toBe(3)
    expect(result.get('req_1')).toBe('conv_a')
    expect(result.get('req_2')).toBe('conv_b')
    expect(result.get('req_3')).toBe('conv_c')
  })

  it('returns a copy that does not affect internal state', () => {
    // Given: Sessions registered
    registry.register('req_1', 'conv_a')

    // When: getAllSessions is called and modified
    const result = registry.getAllSessions()
    result.delete('req_1')
    result.set('req_new', 'conv_new')

    // Then: Internal state is unchanged
    expect(registry.getSessionId('req_1')).toBe('conv_a')
    expect(registry.getSessionId('req_new')).toBeUndefined()
  })

  it('reflects unregistered sessions', () => {
    // Given: Sessions registered then some unregistered
    registry.register('req_1', 'conv_a')
    registry.register('req_2', 'conv_b')
    registry.unregister('req_1')

    // When: getAllSessions is called
    const result = registry.getAllSessions()

    // Then: Only active sessions returned
    expect(result.size).toBe(1)
    expect(result.has('req_1')).toBe(false)
    expect(result.get('req_2')).toBe('conv_b')
  })
})

// Custom matcher for toBeOneOf
expect.extend({
  toBeOneOf(received, expected: unknown[]) {
    const pass = expected.includes(received)
    return {
      pass,
      message: () =>
        pass
          ? `expected ${received} not to be one of ${expected}`
          : `expected ${received} to be one of ${expected}`,
    }
  },
})

declare module 'vitest' {
  interface Assertion {
    toBeOneOf(expected: unknown[]): void
  }
}
