/**
 * Test Utilities for RequestRegistry and Concurrent Sessions Phase 0
 *
 * These utilities provide:
 * - Mock Tauri IPC commands for database operations
 * - Performance measurement helpers
 * - Test factory functions for creating registry instances
 */

import { vi, type Mock } from 'vitest'

// =============================================================================
// Types
// =============================================================================

/**
 * Active conversation record from database
 */
export interface ActiveConversation {
  id: string
  active_request_id: string | null
}

/**
 * Batch update item for active requests
 */
export interface BatchUpdateItem {
  conversation_id: string
  request_id: string | null
}

/**
 * Options for creating a mock RequestRegistry
 */
export interface MockRegistryOptions {
  /** Simulate database response delay in ms */
  dbDelay?: number
  /** Number of consecutive write failures before success */
  dbFailures?: number
  /** Initial mappings to populate registry */
  initialMappings?: Map<string, string>
  /** Throw on batch update */
  throwOnBatch?: boolean
}

/**
 * Options for mock Tauri database commands
 */
export interface MockTauriDbOptions {
  /** Active conversations to return from get_active_conversations */
  activeConversations?: ActiveConversation[]
  /** Throw error on batch_update_active_requests */
  throwOnBatch?: boolean
  /** Delay responses by this many ms */
  responseDelay?: number
  /** Fail first N batch operations */
  failFirstNBatches?: number
  /** Throw on get_active_conversations */
  throwOnGetActive?: boolean
  /** Schema version to return */
  schemaVersion?: number
}

/**
 * Latency measurement result
 */
export interface LatencyResult {
  p50: number
  p95: number
  p99: number
  min: number
  max: number
  mean: number
  measurements: number[]
}

// =============================================================================
// Mock State
// =============================================================================

let mockInvoke: Mock | null = null
let batchCallCount = 0
let mockOptions: MockTauriDbOptions = {}

// =============================================================================
// Mock Tauri Commands
// =============================================================================

/**
 * Mock Tauri invoke for database commands used by RequestRegistry
 *
 * Mocks these commands:
 * - get_active_conversations: Returns list of active conversations
 * - update_active_request: Updates single conversation's active_request_id
 * - batch_update_active_requests: Batch updates multiple conversations
 * - get_schema_version: Returns database schema version
 *
 * @example
 * ```ts
 * beforeEach(() => {
 *   mockTauriDbCommands({
 *     activeConversations: [
 *       { id: 'conv_1', active_request_id: 'req_a' }
 *     ]
 *   })
 * })
 * ```
 */
export function mockTauriDbCommands(options: MockTauriDbOptions = {}): void {
  mockOptions = options
  batchCallCount = 0

  // Create mock invoke function
  mockInvoke = vi.fn().mockImplementation(async (cmd: string, args?: unknown) => {
    // Simulate delay if configured
    if (options.responseDelay) {
      await delay(options.responseDelay)
    }

    switch (cmd) {
      case 'get_active_conversations':
        if (options.throwOnGetActive) {
          throw new Error('Database connection failed')
        }
        return options.activeConversations ?? []

      case 'update_active_request': {
        const { conversation_id, request_id } = args as {
          conversation_id: string
          request_id: string | null
        }
        // Update mock state if we're tracking it
        if (options.activeConversations) {
          const conv = options.activeConversations.find((c) => c.id === conversation_id)
          if (conv) {
            conv.active_request_id = request_id
          }
        }
        return { success: true }
      }

      case 'batch_update_active_requests': {
        batchCallCount++

        // Check if we should fail this batch
        if (options.failFirstNBatches && batchCallCount <= options.failFirstNBatches) {
          throw new Error(`Batch update failed (attempt ${batchCallCount})`)
        }

        if (options.throwOnBatch) {
          throw new Error('Batch update failed: database error')
        }

        const { updates } = args as { updates: BatchUpdateItem[] }
        // Apply updates to mock state
        if (options.activeConversations) {
          for (const update of updates) {
            const conv = options.activeConversations.find(
              (c) => c.id === update.conversation_id
            )
            if (conv) {
              conv.active_request_id = update.request_id
            }
          }
        }
        return { success: true, updated: updates.length }
      }

      case 'get_schema_version':
        return options.schemaVersion ?? 1

      default:
        throw new Error(`Unknown command: ${cmd}`)
    }
  })

  // Mock @tauri-apps/api/core invoke
  vi.mock('@tauri-apps/api/core', () => ({
    invoke: (...args: unknown[]) => mockInvoke?.(...args),
  }))
}

/**
 * Get the mock invoke function for assertions
 */
export function getMockInvoke(): Mock | null {
  return mockInvoke
}

/**
 * Get the number of times batch_update_active_requests was called
 */
export function getBatchCallCount(): number {
  return batchCallCount
}

/**
 * Reset batch call count (useful between test cases)
 */
export function resetBatchCallCount(): void {
  batchCallCount = 0
}

/**
 * Clear all Tauri mocks
 */
export function clearTauriMocks(): void {
  mockInvoke = null
  batchCallCount = 0
  mockOptions = {}
  vi.clearAllMocks()
}

// =============================================================================
// Performance Measurement
// =============================================================================

/**
 * Measures function execution time with percentile reporting
 *
 * @param fn - Async function to measure
 * @param iterations - Number of times to run the function
 * @returns Latency statistics including p50, p95, p99
 *
 * @example
 * ```ts
 * const result = await measureLatency(
 *   () => registry.register('req_123', 'session_abc'),
 *   100
 * )
 * expect(result.p95).toBeLessThan(2) // <2ms
 * ```
 */
export async function measureLatency(
  fn: () => void | Promise<void>,
  iterations: number
): Promise<LatencyResult> {
  const measurements: number[] = []

  for (let i = 0; i < iterations; i++) {
    const start = performance.now()
    await fn()
    const end = performance.now()
    measurements.push(end - start)
  }

  // Sort for percentile calculations
  const sorted = [...measurements].sort((a, b) => a - b)

  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    mean: measurements.reduce((a, b) => a + b, 0) / measurements.length,
    measurements,
  }
}

/**
 * Calculate percentile from sorted array
 */
function percentile(sorted: number[], p: number): number {
  const index = Math.ceil((p / 100) * sorted.length) - 1
  return sorted[Math.max(0, index)]
}

// =============================================================================
// Test Factories
// =============================================================================

/**
 * Creates a mock RequestRegistry instance for unit tests
 *
 * NOTE: This function returns a placeholder until RequestRegistry is implemented.
 * Tests using this should fail with "RequestRegistry is not defined" or similar.
 *
 * @param options - Configuration for the mock registry
 * @returns RequestRegistry instance (placeholder)
 */
export function createMockRegistry(options: MockRegistryOptions = {}): unknown {
  // Setup database mocks based on options
  mockTauriDbCommands({
    responseDelay: options.dbDelay,
    failFirstNBatches: options.dbFailures,
    throwOnBatch: options.throwOnBatch,
  })

  // NOTE: RequestRegistry does not exist yet - this will cause tests to fail
  // which is the expected RED state for TDD
  throw new Error(
    'RequestRegistry is not implemented yet. ' +
      'This error confirms tests are in RED state.'
  )
}

/**
 * Creates test data for active conversations
 *
 * @param count - Number of conversations to generate
 * @returns Array of ActiveConversation records
 */
export function createActiveConversations(count: number): ActiveConversation[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `conv_${String(i).padStart(12, '0')}`,
    active_request_id: `req_${String(i).padStart(12, '0')}`,
  }))
}

/**
 * Creates a batch update payload for testing
 *
 * @param items - Array of [conversationId, requestId] tuples
 * @returns BatchUpdateItem array
 */
export function createBatchUpdate(
  items: Array<[string, string | null]>
): BatchUpdateItem[] {
  return items.map(([conversation_id, request_id]) => ({
    conversation_id,
    request_id,
  }))
}

// =============================================================================
// Timing Utilities
// =============================================================================

/**
 * Promise-based delay
 */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Wait for a condition to be true with timeout
 *
 * @param condition - Function that returns true when condition is met
 * @param timeout - Maximum time to wait in ms
 * @param interval - Check interval in ms
 */
export async function waitFor(
  condition: () => boolean,
  timeout = 5000,
  interval = 10
): Promise<void> {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeout) {
      throw new Error(`waitFor timeout after ${timeout}ms`)
    }
    await delay(interval)
  }
}

/**
 * Advance timers and flush promises
 * Useful for testing batched/debounced operations
 */
export async function advanceTimersAndFlush(ms: number): Promise<void> {
  vi.advanceTimersByTime(ms)
  // Flush microtask queue
  await Promise.resolve()
  await Promise.resolve()
}

// =============================================================================
// Event Simulation
// =============================================================================

/**
 * Simulates a Tauri close-requested event for shutdown testing
 *
 * @returns Promise that resolves when event handlers have been called
 */
export async function simulateCloseRequested(): Promise<void> {
  // Mock the listen function and trigger close-requested
  const { emit } = await import('@tauri-apps/api/event')
  await emit('tauri://close-requested', {})
}

/**
 * Mock Tauri event listening for shutdown tests
 */
export function mockTauriEvents(): {
  triggerClose: () => void
  listeners: Map<string, Array<(event: unknown) => void>>
} {
  const listeners = new Map<string, Array<(event: unknown) => void>>()

  vi.mock('@tauri-apps/api/event', () => ({
    listen: vi.fn((event: string, handler: (event: unknown) => void) => {
      if (!listeners.has(event)) {
        listeners.set(event, [])
      }
      listeners.get(event)!.push(handler)
      // Return unlisten function
      return Promise.resolve(() => {
        const handlers = listeners.get(event)
        if (handlers) {
          const idx = handlers.indexOf(handler)
          if (idx >= 0) handlers.splice(idx, 1)
        }
      })
    }),
    emit: vi.fn(),
  }))

  return {
    triggerClose: () => {
      const handlers = listeners.get('tauri://close-requested')
      if (handlers) {
        handlers.forEach((h) => h({ event: 'tauri://close-requested', payload: {} }))
      }
    },
    listeners,
  }
}

// =============================================================================
// Assertion Helpers
// =============================================================================

/**
 * Assert that a function completes within a time limit
 *
 * @param fn - Function to execute
 * @param maxMs - Maximum allowed execution time
 * @param message - Custom error message
 */
export async function assertCompletesWithin(
  fn: () => void | Promise<void>,
  maxMs: number,
  message?: string
): Promise<void> {
  const start = performance.now()
  await fn()
  const elapsed = performance.now() - start

  if (elapsed > maxMs) {
    throw new Error(
      message ?? `Expected to complete within ${maxMs}ms but took ${elapsed.toFixed(2)}ms`
    )
  }
}

/**
 * Assert that memory usage stays within bounds after operations
 * Note: This is approximate and depends on V8's GC behavior
 *
 * @param fn - Function to execute
 * @param maxGrowthPercent - Maximum allowed memory growth
 */
export async function assertNoMemoryLeak(
  fn: () => void | Promise<void>,
  maxGrowthPercent = 5
): Promise<void> {
  // Force GC if available (node --expose-gc)
  if (typeof global.gc === 'function') {
    global.gc()
  }

  const before = process.memoryUsage().heapUsed

  await fn()

  if (typeof global.gc === 'function') {
    global.gc()
  }

  const after = process.memoryUsage().heapUsed
  const growthPercent = ((after - before) / before) * 100

  if (growthPercent > maxGrowthPercent) {
    throw new Error(
      `Memory grew by ${growthPercent.toFixed(1)}% (max allowed: ${maxGrowthPercent}%)`
    )
  }
}
