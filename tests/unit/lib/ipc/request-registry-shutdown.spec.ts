/**
 * RequestRegistry Shutdown Hook Tests
 *
 * TDD Test Plan Reference: Section 1.4 - Shutdown Hook (TIGER-A Mitigation)
 *
 * These tests verify:
 * - Flush is called before app closes
 * - Pending writes are persisted
 * - Hook is idempotent
 * - Graceful degradation on flush failure
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  RequestRegistry,
  resetRequestRegistry,
  setMockInvoke,
  setMockListen,
  resetMocks,
} from '@/lib/ipc/request-registry'

// =============================================================================
// Mock Tauri
// =============================================================================

let batchCallCount = 0
let flushCalled = false
let shutdownHandler: (() => Promise<void>) | null = null
let throwOnBatch = false

function createMockInvoke() {
  return async (cmd: string, args?: unknown) => {
    switch (cmd) {
      case 'get_active_conversations':
        return []
      case 'batch_update_active_requests':
        batchCallCount++
        flushCalled = true
        if (throwOnBatch) {
          throw new Error('Database error')
        }
        return { success: true }
      default:
        throw new Error(`Unknown command: ${cmd}`)
    }
  }
}

function createMockListen() {
  return async (event: string, handler: (event: unknown) => void) => {
    if (event === 'tauri://close-requested') {
      shutdownHandler = handler as () => Promise<void>
    }
    return () => {
      shutdownHandler = null
    }
  }
}

// =============================================================================
// Section 1.4: Shutdown Hook Tests (TIGER-A Mitigation)
// =============================================================================

describe('RequestRegistry Shutdown Hook', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    batchCallCount = 0
    flushCalled = false
    shutdownHandler = null
    throwOnBatch = false
    resetMocks()
    setMockInvoke(createMockInvoke())
    setMockListen(createMockListen())
    resetRequestRegistry()
    registry = new RequestRegistry()
    registry._reset()
  })

  afterEach(() => {
    vi.useRealTimers()
    registry.cleanup()
    resetMocks()
  })

  it('flush is called before app closes', async () => {
    // Given: Registry with pending writes and shutdown hook setup
    await registry.setupShutdownHook()
    registry.register('req_1', 'session_a')

    // Verify shutdown handler is registered
    expect(shutdownHandler).not.toBeNull()

    // When: Shutdown event is triggered
    if (shutdownHandler) {
      await shutdownHandler()
    }

    // Then: flush() was called (batch update invoked)
    expect(flushCalled).toBe(true)
    expect(batchCallCount).toBe(1)
  })

  it('pending writes are persisted during shutdown', async () => {
    // Given: Registry with multiple pending writes
    await registry.setupShutdownHook()
    registry.register('req_1', 'session_a')
    registry.register('req_2', 'session_b')
    registry.register('req_3', 'session_c')

    // When: Shutdown event is triggered
    if (shutdownHandler) {
      await shutdownHandler()
    }

    // Then: All writes persisted in single batch
    expect(batchCallCount).toBe(1)
  })

  it('shutdown hook is idempotent', async () => {
    // Given: Registry with pending writes
    await registry.setupShutdownHook()
    registry.register('req_1', 'session_a')

    // When: Shutdown triggered multiple times
    if (shutdownHandler) {
      await shutdownHandler()
      await shutdownHandler()
      await shutdownHandler()
    }

    // Then: Only one flush occurred
    expect(batchCallCount).toBe(1)
  })

  it('graceful degradation on flush failure during shutdown', async () => {
    // Given: Database will fail on flush
    throwOnBatch = true
    await registry.setupShutdownHook()
    registry.register('req_1', 'session_a')

    // Capture console.error
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // When: Shutdown triggered
    if (shutdownHandler) {
      await shutdownHandler()
    }

    // Then: Error is logged but app continues to close
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[RequestRegistry]'),
      expect.any(Error)
    )

    errorSpy.mockRestore()
  })

  it('setupShutdownHook is idempotent', async () => {
    // Given: Registry
    // When: setupShutdownHook called multiple times
    await registry.setupShutdownHook()
    await registry.setupShutdownHook()
    await registry.setupShutdownHook()

    registry.register('req_1', 'session_a')

    // Trigger shutdown
    if (shutdownHandler) {
      await shutdownHandler()
    }

    // Then: Only one flush
    expect(batchCallCount).toBe(1)
  })

  it('cleanup removes shutdown listener', async () => {
    // Given: Registry with shutdown hook setup
    await registry.setupShutdownHook()
    expect(shutdownHandler).not.toBeNull()

    // When: cleanup is called
    registry.cleanup()

    // Then: Shutdown handler is removed
    expect(shutdownHandler).toBeNull()
  })
})

// =============================================================================
// Explicit Flush Tests
// =============================================================================

describe('RequestRegistry Explicit Flush', () => {
  let registry: RequestRegistry

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    batchCallCount = 0
    flushCalled = false
    throwOnBatch = false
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

  it('flush() persists all pending writes immediately', async () => {
    // Given: Registry with pending writes
    registry.register('req_1', 'session_a')
    registry.register('req_2', 'session_b')

    // Verify no flush has occurred yet
    expect(batchCallCount).toBe(0)

    // When: flush() is called explicitly
    await registry.flush()

    // Then: All writes persisted
    expect(batchCallCount).toBe(1)
  })

  it('flush() cancels scheduled timer', async () => {
    // Given: Registry with pending writes (timer scheduled)
    registry.register('req_1', 'session_a')

    // When: flush() called before timer fires
    await registry.flush()

    // Then: Flush occurred
    expect(batchCallCount).toBe(1)

    // Advance past when timer would have fired
    await vi.advanceTimersByTimeAsync(200)

    // Then: No additional flush
    expect(batchCallCount).toBe(1)
  })

  it('flush() with no pending writes is no-op', async () => {
    // Given: Empty registry
    // When: flush() called
    await registry.flush()

    // Then: No batch call
    expect(batchCallCount).toBe(0)
  })

  it('flush() clears pending writes buffer', async () => {
    // Given: Registry with pending writes
    registry.register('req_1', 'session_a')
    expect(registry._getPendingWriteCount()).toBe(1)

    // When: flush() called
    await registry.flush()

    // Then: Pending writes cleared
    expect(registry._getPendingWriteCount()).toBe(0)
  })
})
