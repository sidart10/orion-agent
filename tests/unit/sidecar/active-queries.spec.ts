/**
 * Active Queries Tests — Per-Conversation Mutex
 *
 * Phase 2A of PLAN-concurrent-session-reliability
 *
 * Tests:
 * - acquireConversationLock serializes concurrent calls for same conversationId
 * - Different conversationIds can run in parallel
 * - Lock release allows next waiter to proceed
 * - Safety timeout releases stuck locks after 120s
 * - Re-entrance after release works correctly
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'

import {
  getActiveQuery,
  setActiveQuery,
  deleteActiveQuery,
  getActiveQueries,
  acquireConversationLock,
  _resetLocks,
} from '../../../src-tauri/sidecar/query/active-queries.mjs'

// =============================================================================
// Existing functionality (regression tests)
// =============================================================================

describe('active-queries: existing Map operations', () => {
  beforeEach(() => {
    // Clean up any leftover queries
    for (const id of getActiveQueries().keys()) {
      deleteActiveQuery(id)
    }
  })

  it('setActiveQuery stores and getActiveQuery retrieves', () => {
    const mockQuery = { close: vi.fn() }
    setActiveQuery('req-1', mockQuery)
    expect(getActiveQuery('req-1')).toBe(mockQuery)
  })

  it('deleteActiveQuery removes a query', () => {
    setActiveQuery('req-2', { close: vi.fn() })
    deleteActiveQuery('req-2')
    expect(getActiveQuery('req-2')).toBeUndefined()
  })

  it('getActiveQueries returns the Map', () => {
    setActiveQuery('req-3', { close: vi.fn() })
    const map = getActiveQueries()
    expect(map).toBeInstanceOf(Map)
    expect(map.has('req-3')).toBe(true)
    deleteActiveQuery('req-3')
  })
})

// =============================================================================
// Per-Conversation Mutex (Phase 2A)
// =============================================================================

describe('active-queries: acquireConversationLock', () => {
  beforeEach(() => {
    _resetLocks()
  })

  afterEach(() => {
    _resetLocks()
  })

  it('acquires a lock for a conversation and returns an unlock function', async () => {
    const unlock = await acquireConversationLock('conv-1')
    expect(typeof unlock).toBe('function')
    unlock()
  })

  it('serializes concurrent calls for the same conversationId', async () => {
    const order: number[] = []

    const unlock1 = await acquireConversationLock('conv-serial')
    // Start second lock acquisition (will wait)
    const promise2 = acquireConversationLock('conv-serial').then(unlock => {
      order.push(2)
      return unlock
    })

    // First lock holder does work
    order.push(1)
    unlock1()

    // Now second lock should resolve
    const unlock2 = await promise2
    unlock2()

    expect(order).toEqual([1, 2])
  })

  it('allows different conversationIds to run in parallel', async () => {
    const order: string[] = []

    const unlock1 = await acquireConversationLock('conv-A')
    const unlock2 = await acquireConversationLock('conv-B')

    // Both acquired simultaneously — no blocking
    order.push('A-acquired')
    order.push('B-acquired')

    unlock1()
    unlock2()

    expect(order).toEqual(['A-acquired', 'B-acquired'])
  })

  it('queues multiple waiters and processes them in order', async () => {
    const order: number[] = []

    const unlock1 = await acquireConversationLock('conv-queue')

    // Queue up 3 more waiters
    const p2 = acquireConversationLock('conv-queue').then(u => { order.push(2); return u })
    const p3 = acquireConversationLock('conv-queue').then(u => { order.push(3); return u })

    // Allow microtasks to settle
    await new Promise(r => setTimeout(r, 10))

    order.push(1)
    unlock1()

    const unlock2 = await p2
    unlock2()

    const unlock3 = await p3
    unlock3()

    expect(order).toEqual([1, 2, 3])
  })

  it('re-acquire works after release', async () => {
    const unlock1 = await acquireConversationLock('conv-reuse')
    unlock1()

    // Should be able to acquire again immediately
    const unlock2 = await acquireConversationLock('conv-reuse')
    expect(typeof unlock2).toBe('function')
    unlock2()
  })

  it('safety timeout releases the lock after 120s', async () => {
    vi.useFakeTimers()

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const unlock1 = await acquireConversationLock('conv-timeout')

    // Start a second lock acquisition (will wait)
    let secondResolved = false
    const p2 = acquireConversationLock('conv-timeout').then(u => {
      secondResolved = true
      return u
    })

    // Advance time past the safety timeout (120s)
    vi.advanceTimersByTime(121_000)
    await vi.runAllTimersAsync()

    // The safety timeout should have fired, releasing the lock
    // Give microtasks a chance to settle
    await Promise.resolve()
    await Promise.resolve()

    expect(secondResolved).toBe(true)
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('SAFETY: Force-releasing lock')
    )

    const unlock2 = await p2
    unlock2()

    consoleErrorSpy.mockRestore()
    vi.useRealTimers()
  })

  it('clearTimeout is called on normal release (no safety timeout leak)', async () => {
    vi.useFakeTimers()

    const unlock = await acquireConversationLock('conv-clean')
    // Release normally — safety timer should be cleared
    unlock()

    // Advancing past 120s should NOT trigger the safety timeout
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.advanceTimersByTime(130_000)

    expect(consoleErrorSpy).not.toHaveBeenCalled()

    consoleErrorSpy.mockRestore()
    vi.useRealTimers()
  })

  it('unlock is safe to call multiple times', async () => {
    const unlock = await acquireConversationLock('conv-double')
    unlock()
    // Second call should be a no-op (no throw)
    expect(() => unlock()).not.toThrow()
  })
})
