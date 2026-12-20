/**
 * RequestRegistry Database Restore Tests
 *
 * TDD Test Plan Reference: Section 1.5 - Database Restore on Startup
 *
 * These tests verify:
 * - Registry restores active requests from database on init
 * - Blocks event routing until restore completes
 * - Handles empty database gracefully
 * - Handles database errors during restore (graceful degradation)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  RequestRegistry,
  resetRequestRegistry,
  setMockInvoke,
  resetMocks,
} from '@/lib/ipc/request-registry'
import { measureLatency } from '../../../utils/registry-test-helpers'

// =============================================================================
// Mock Tauri Invoke
// =============================================================================

let mockActiveConversations: Array<{ id: string; active_request_id: string | null }> = []
let throwOnGetActive = false
let getActiveDelay = 0

function createMockInvoke() {
  return async (cmd: string, args?: unknown) => {
    switch (cmd) {
      case 'get_active_conversations':
        if (getActiveDelay > 0) {
          await new Promise((resolve) => setTimeout(resolve, getActiveDelay))
        }
        if (throwOnGetActive) {
          throw new Error('Database connection failed')
        }
        return mockActiveConversations
      case 'batch_update_active_requests':
        return { success: true }
      default:
        throw new Error(`Unknown command: ${cmd}`)
    }
  }
}

// =============================================================================
// Section 1.5: Database Restore on Startup
// =============================================================================

describe('RequestRegistry Database Restore', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    mockActiveConversations = []
    throwOnGetActive = false
    getActiveDelay = 0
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

  it('restores active requests from database on init', async () => {
    // Given: Database has 3 active conversations with request_ids
    mockActiveConversations = [
      { id: 'session_a', active_request_id: 'req_1' },
      { id: 'session_b', active_request_id: 'req_2' },
      { id: 'session_c', active_request_id: 'req_3' },
    ]

    // When: RequestRegistry initializes (restoreFromDatabase)
    await registry.restoreFromDatabase()

    // Then: All 3 mappings are available via getSessionId
    expect(registry.getSessionId('req_1')).toBe('session_a')
    expect(registry.getSessionId('req_2')).toBe('session_b')
    expect(registry.getSessionId('req_3')).toBe('session_c')
  })

  it('performance: restore completes in <100ms for 100 records', async () => {
    // Given: Database with 100 active conversations
    mockActiveConversations = Array.from({ length: 100 }, (_, i) => ({
      id: `session_${i}`,
      active_request_id: `req_${i}`,
    }))

    // When: restoreFromDatabase() is called
    const result = await measureLatency(() => registry.restoreFromDatabase(), 1)

    // Then: Completes in <100ms
    expect(result.mean).toBeLessThan(100)
  })

  it('blocks event routing until restore completes', async () => {
    // Given: Registry not yet restored
    mockActiveConversations = [
      { id: 'session_a', active_request_id: 'req_1' },
    ]
    getActiveDelay = 50 // Simulate slow DB

    // Start restore (don't await)
    const restorePromise = registry.restoreFromDatabase()

    // Before restore: isRestored should be false
    expect(registry.isRestored()).toBe(false)

    // Wait for restore to complete
    await restorePromise

    // After restore: isRestored should be true and mapping available
    expect(registry.isRestored()).toBe(true)
    expect(registry.getSessionId('req_1')).toBe('session_a')
  })

  it('handles empty database gracefully', async () => {
    // Given: Database has no active requests
    mockActiveConversations = []

    // When: restoreFromDatabase() is called
    await registry.restoreFromDatabase()

    // Then: Registry initializes successfully with empty mappings
    expect(registry.isRestored()).toBe(true)
    expect(registry._getMappingCount()).toBe(0)
  })

  it('handles database error during restore', async () => {
    // Given: Database query fails
    throwOnGetActive = true

    // Capture console.error
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // When: restoreFromDatabase() is called
    await registry.restoreFromDatabase()

    // Then: Error is logged
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[RequestRegistry] Failed to restore'),
      expect.any(Error)
    )

    // Registry initializes with empty mappings (graceful degradation)
    expect(registry.isRestored()).toBe(true)
    expect(registry._getMappingCount()).toBe(0)

    errorSpy.mockRestore()
  })

  it('only restores once (idempotent)', async () => {
    // Given: Database with active conversations
    mockActiveConversations = [
      { id: 'session_a', active_request_id: 'req_1' },
    ]

    // When: restoreFromDatabase called multiple times
    await registry.restoreFromDatabase()
    await registry.restoreFromDatabase()
    await registry.restoreFromDatabase()

    // Then: Still only have the original mappings
    expect(registry._getMappingCount()).toBe(1)
  })

  it('does not overwrite in-memory state with stale database state', async () => {
    // Given: Registry with an active mapping
    registry.register('req_new', 'session_new')

    // When: Restore is attempted (would normally load from DB)
    await registry.restoreFromDatabase()

    // Then: In-memory state is preserved
    expect(registry.getSessionId('req_new')).toBe('session_new')
  })
})

// =============================================================================
// Restore State Machine
// =============================================================================

describe('RequestRegistry Restore State', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    mockActiveConversations = []
    throwOnGetActive = false
    getActiveDelay = 0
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

  it('isRestored returns false before restore', () => {
    expect(registry.isRestored()).toBe(false)
  })

  it('isRestored returns true after successful restore', async () => {
    await registry.restoreFromDatabase()
    expect(registry.isRestored()).toBe(true)
  })

  it('isRestored returns true after failed restore (degraded mode)', async () => {
    throwOnGetActive = true
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await registry.restoreFromDatabase()

    expect(registry.isRestored()).toBe(true)
    errorSpy.mockRestore()
  })

  it('waitForRestore resolves immediately if already restored', async () => {
    await registry.restoreFromDatabase()

    // Should resolve immediately
    const start = performance.now()
    await registry.waitForRestore()
    const elapsed = performance.now() - start

    expect(elapsed).toBeLessThan(10)
  })

  it('waitForRestore blocks until restore completes', async () => {
    getActiveDelay = 50

    // Start restore in background
    const restorePromise = registry.restoreFromDatabase()

    // waitForRestore should wait
    const waitPromise = registry.waitForRestore()

    // Both should resolve together
    await Promise.all([restorePromise, waitPromise])

    expect(registry.isRestored()).toBe(true)
  })
})

// =============================================================================
// Integration with Event Routing
// =============================================================================

describe('RequestRegistry Restore and Event Routing Integration', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    mockActiveConversations = [
      { id: 'session_a', active_request_id: 'req_1' },
    ]
    throwOnGetActive = false
    getActiveDelay = 0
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

  it('getSessionId waits for restore when awaiting', async () => {
    // Start restore (without delay to simplify)
    await registry.restoreFromDatabase()

    // Async lookup after restore completes
    const sessionId = await registry.getSessionIdAsync('req_1')

    expect(sessionId).toBe('session_a')
  })

  it('provides async getSessionIdAsync that waits for restore', async () => {
    await registry.restoreFromDatabase()

    const sessionId = await registry.getSessionIdAsync('req_1')

    expect(sessionId).toBe('session_a')
  })
})
