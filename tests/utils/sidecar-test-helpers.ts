/**
 * Test Utilities for Multi-Sidecar Architecture
 *
 * These utilities provide mock implementations for testing:
 * - SidecarHandle: Per-conversation sidecar process handle
 * - SidecarRegistry: Registry managing multiple sidecars
 * - Event capture and simulation
 */

import { vi, type Mock } from 'vitest'

// =============================================================================
// Types
// =============================================================================

/**
 * Mock SidecarHandle representing a single sidecar process
 */
export interface MockSidecarHandle {
  conversationId: string
  isHealthy: boolean
  activeRequest: string | null
  lastActivity: Date
  spawnedAt: Date

  // Methods
  sendCommand: Mock
  hasActiveRequest: () => boolean
  touch: () => void
  kill: Mock
}

/**
 * Mock SidecarRegistry managing multiple sidecars
 */
export interface MockSidecarRegistry {
  sidecars: Map<string, MockSidecarHandle>
  maxSidecars: number

  // Methods
  getOrSpawn: Mock
  get: (conversationId: string) => MockSidecarHandle | undefined
  kill: Mock
  shutdown: Mock
  count: () => number
  startHealthChecks: Mock
}

/**
 * Event capture for testing event routing
 */
export interface EventCapture {
  events: Array<{
    type: string
    payload: unknown
    timestamp: Date
  }>

  push: (type: string, payload: unknown) => void
  getByType: (type: string) => Array<{ payload: unknown; timestamp: Date }>
  getByConversationId: (conversationId: string) => Array<{ type: string; payload: unknown }>
  clear: () => void
}

/**
 * Options for creating mock SidecarHandle
 */
export interface MockSidecarHandleOptions {
  conversationId: string
  isHealthy?: boolean
  activeRequest?: string | null
  lastActivity?: Date
  sendCommandDelay?: number
  killShouldFail?: boolean
}

/**
 * Options for creating mock SidecarRegistry
 */
export interface MockSidecarRegistryOptions {
  maxSidecars?: number
  initialSidecars?: Map<string, MockSidecarHandleOptions>
  spawnDelay?: number
  spawnShouldFail?: boolean
  killShouldFail?: boolean
}

// =============================================================================
// Mock Implementations
// =============================================================================

/**
 * Create a mock SidecarHandle for testing
 *
 * @example
 * const handle = createMockSidecarHandle({ conversationId: 'conv_123' })
 * await handle.sendCommand({ type: 'query', prompt: 'Hello' })
 * expect(handle.sendCommand).toHaveBeenCalled()
 */
export function createMockSidecarHandle(options: MockSidecarHandleOptions): MockSidecarHandle {
  const {
    conversationId,
    isHealthy = true,
    activeRequest = null,
    lastActivity = new Date(),
    sendCommandDelay = 0,
    killShouldFail = false,
  } = options

  const handle: MockSidecarHandle = {
    conversationId,
    isHealthy,
    activeRequest,
    lastActivity,
    spawnedAt: new Date(),

    sendCommand: vi.fn().mockImplementation(async () => {
      if (sendCommandDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, sendCommandDelay))
      }
      handle.touch()
      return undefined
    }),

    hasActiveRequest() {
      return this.activeRequest !== null
    },

    touch() {
      this.lastActivity = new Date()
    },

    kill: vi.fn().mockImplementation(async function(this: MockSidecarHandle) {
      if (killShouldFail) {
        throw new Error('Failed to kill sidecar')
      }
      this.isHealthy = false
      return undefined
    }),
  }

  // Bind kill function to the handle object
  handle.kill = handle.kill.bind(handle)

  return handle
}

/**
 * Create a mock SidecarRegistry for testing
 *
 * @example
 * const registry = createMockRegistry({ maxSidecars: 5 })
 * const handle = await registry.getOrSpawn('conv_123', mockWindow)
 * expect(registry.count()).toBe(1)
 */
export function createMockRegistry(options: MockSidecarRegistryOptions = {}): MockSidecarRegistry {
  const {
    maxSidecars = 5,
    initialSidecars = new Map(),
    spawnDelay = 0,
    spawnShouldFail = false,
    killShouldFail = false,
  } = options

  const sidecars = new Map<string, MockSidecarHandle>()

  // Initialize with provided sidecars
  for (const [convId, opts] of initialSidecars.entries()) {
    sidecars.set(convId, createMockSidecarHandle(opts))
  }

  const registry: MockSidecarRegistry = {
    sidecars,
    maxSidecars,

    getOrSpawn: vi.fn().mockImplementation(async (conversationId: string) => {
      // Return existing if found
      if (sidecars.has(conversationId)) {
        const existing = sidecars.get(conversationId)!
        existing.touch()
        return existing
      }

      // Check capacity
      if (sidecars.size >= maxSidecars) {
        // Try to evict LRU idle
        let lruIdle: { id: string; handle: MockSidecarHandle } | null = null

        for (const [id, handle] of sidecars.entries()) {
          if (!handle.hasActiveRequest()) {
            if (!lruIdle || handle.lastActivity < lruIdle.handle.lastActivity) {
              lruIdle = { id, handle }
            }
          }
        }

        if (lruIdle) {
          await lruIdle.handle.kill()
          sidecars.delete(lruIdle.id)
        } else {
          throw new Error(
            `Maximum ${maxSidecars} active conversations reached. Close an existing conversation to start a new one.`
          )
        }
      }

      if (spawnShouldFail) {
        throw new Error('Failed to spawn sidecar')
      }

      if (spawnDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, spawnDelay))
      }

      // Create new sidecar
      const handle = createMockSidecarHandle({
        conversationId,
        killShouldFail,
      })
      sidecars.set(conversationId, handle)

      return handle
    }),

    get(conversationId: string) {
      return sidecars.get(conversationId)
    },

    kill: vi.fn().mockImplementation(async (conversationId: string) => {
      const handle = sidecars.get(conversationId)
      if (handle) {
        await handle.kill()
        sidecars.delete(conversationId)
      }
      // Idempotent: no error if not found
      return undefined
    }),

    shutdown: vi.fn().mockImplementation(async () => {
      const killPromises: Promise<void>[] = []

      for (const [id, handle] of sidecars.entries()) {
        killPromises.push(
          (async () => {
            try {
              await handle.kill()
            } catch {
              // Ignore kill errors during shutdown
            }
            sidecars.delete(id)
          })()
        )
      }

      await Promise.all(killPromises)
      return undefined
    }),

    count() {
      return sidecars.size
    },

    startHealthChecks: vi.fn().mockReturnValue(undefined),
  }

  return registry
}

/**
 * Simulate a sidecar crash
 *
 * @example
 * simulateSidecarCrash(registry, 'conv_123')
 * expect(registry.get('conv_123')?.isHealthy).toBe(false)
 */
export function simulateSidecarCrash(registry: MockSidecarRegistry, conversationId: string): void {
  const handle = registry.sidecars.get(conversationId)
  if (handle) {
    handle.isHealthy = false
    // Crash doesn't remove from registry - health check does that
  }
}

/**
 * Simulate a ping timeout (sidecar not responding)
 *
 * @example
 * simulatePingTimeout(registry, 'conv_123')
 * // Health check will mark as unhealthy and restart
 */
export function simulatePingTimeout(registry: MockSidecarRegistry, conversationId: string): void {
  const handle = registry.sidecars.get(conversationId)
  if (handle) {
    handle.isHealthy = false
    handle.sendCommand.mockRejectedValueOnce(new Error('Ping timeout'))
  }
}

/**
 * Create an event capture for testing event routing
 *
 * @example
 * const capture = captureEmittedEvents()
 * // Emit events...
 * capture.push('orion://message/chunk', { id: 'req_1', content: 'Hello' })
 * expect(capture.getByType('orion://message/chunk')).toHaveLength(1)
 */
export function captureEmittedEvents(): EventCapture {
  const events: EventCapture['events'] = []

  return {
    events,

    push(type: string, payload: unknown) {
      events.push({
        type,
        payload,
        timestamp: new Date(),
      })
    },

    getByType(type: string) {
      return events.filter((e) => e.type === type).map(({ payload, timestamp }) => ({ payload, timestamp }))
    },

    getByConversationId(conversationId: string) {
      return events
        .filter((e) => {
          const payload = e.payload as { conversationId?: string }
          return payload?.conversationId === conversationId
        })
        .map(({ type, payload }) => ({ type, payload }))
    },

    clear() {
      events.length = 0
    },
  }
}

// =============================================================================
// Mock Tauri Window
// =============================================================================

/**
 * Create a mock Tauri Window for testing
 */
export interface MockTauriWindow {
  emit: Mock
  listen: Mock
  label: string
}

export function createMockTauriWindow(label = 'main'): MockTauriWindow {
  return {
    emit: vi.fn().mockResolvedValue(undefined),
    listen: vi.fn().mockResolvedValue(() => {}),
    label,
  }
}

// =============================================================================
// Performance Measurement
// =============================================================================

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

/**
 * Measure latency of an async operation
 *
 * @example
 * const result = await measureLatency(async () => {
 *   await registry.getOrSpawn('conv_123', mockWindow)
 * }, 100)
 * expect(result.p95).toBeLessThan(50) // ms
 */
export async function measureLatency(
  operation: () => Promise<void>,
  iterations: number = 100
): Promise<LatencyResult> {
  const measurements: number[] = []

  for (let i = 0; i < iterations; i++) {
    const start = performance.now()
    await operation()
    const end = performance.now()
    measurements.push(end - start)
  }

  measurements.sort((a, b) => a - b)

  const sum = measurements.reduce((a, b) => a + b, 0)

  return {
    p50: measurements[Math.floor(iterations * 0.5)],
    p95: measurements[Math.floor(iterations * 0.95)],
    p99: measurements[Math.floor(iterations * 0.99)],
    min: measurements[0],
    max: measurements[iterations - 1],
    mean: sum / iterations,
    measurements,
  }
}

// =============================================================================
// Assertions
// =============================================================================

/**
 * Assert that no orphan processes remain (all sidecars cleaned up)
 */
export function assertNoOrphanProcesses(registry: MockSidecarRegistry): void {
  if (registry.count() > 0) {
    const orphans = Array.from(registry.sidecars.keys())
    throw new Error(`Orphan sidecar processes found: ${orphans.join(', ')}`)
  }
}

/**
 * Assert that a sidecar exists for a conversation
 */
export function assertSidecarExists(registry: MockSidecarRegistry, conversationId: string): void {
  if (!registry.get(conversationId)) {
    throw new Error(`Expected sidecar for ${conversationId} to exist`)
  }
}

/**
 * Assert that no sidecar exists for a conversation
 */
export function assertNoSidecar(registry: MockSidecarRegistry, conversationId: string): void {
  if (registry.get(conversationId)) {
    throw new Error(`Expected no sidecar for ${conversationId}`)
  }
}
