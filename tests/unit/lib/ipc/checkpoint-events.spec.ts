/**
 * Checkpoint Event Listener Tests
 * File Checkpointing: Gap 5 - Event Listener Integration
 *
 * TDD Phase: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests for Tauri event listeners that wire checkpoint events to the store:
 * - Event subscription registration
 * - Event handler behavior
 * - Event payload validation
 *
 * Test ID Convention: CKPT-EVT-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mocks
// =============================================================================

// Mock Tauri event API
const mockListen = vi.fn()
const mockUnlisten = vi.fn()

// Track listeners by event name for testing
const registeredListeners = new Map<string, Function>()

// Mock request registry
const mockRequestRegistry = {
  getConversationId: vi.fn(),
}

// Mock checkpoint store
const mockCheckpointStore = {
  addCheckpoint: vi.fn(),
  setLastRewindResult: vi.fn(),
  setRewinding: vi.fn(),
  setRewindError: vi.fn(),
}

beforeEach(async () => {
  vi.resetModules()
  registeredListeners.clear()

  // Mock @tauri-apps/api/event
  vi.doMock('@tauri-apps/api/event', () => ({
    listen: vi.fn().mockImplementation(async (eventName: string, handler: Function) => {
      mockListen(eventName, handler)
      registeredListeners.set(eventName, handler)
      return mockUnlisten
    }),
  }))

  // Mock request registry
  vi.doMock('@/lib/ipc/request-registry', () => ({
    requestRegistry: mockRequestRegistry,
  }))

  // Mock checkpoint store
  vi.doMock('@/stores/checkpointStore', () => ({
    useCheckpointStore: {
      getState: () => mockCheckpointStore,
    },
  }))

  vi.clearAllMocks()
})

afterEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
})

// =============================================================================
// Event Subscription Tests
// =============================================================================

describe('Checkpoint Event Listeners', () => {
  describe('Event Subscription', () => {
    // CKPT-EVT-001: Should register listener for checkpoint/tracked event
    it('CKPT-EVT-001: registers orion://checkpoint/tracked listener', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      await subscribeToCheckpointEvents()

      expect(mockListen).toHaveBeenCalledWith(
        'orion://checkpoint/tracked',
        expect.any(Function)
      )
    })

    // CKPT-EVT-002: Should register listener for checkpoint/rewind-result event
    it('CKPT-EVT-002: registers orion://checkpoint/rewind-result listener', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      await subscribeToCheckpointEvents()

      expect(mockListen).toHaveBeenCalledWith(
        'orion://checkpoint/rewind-result',
        expect.any(Function)
      )
    })

    // CKPT-EVT-003: Should return cleanup function
    it('CKPT-EVT-003: returns cleanup function that unsubscribes', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      const cleanup = await subscribeToCheckpointEvents()

      expect(typeof cleanup).toBe('function')

      // Call cleanup
      cleanup()

      // Should have called unlisten for each event
      expect(mockUnlisten).toHaveBeenCalled()
    })
  })

  // =============================================================================
  // Event Handler Tests
  // =============================================================================

  describe('Event Handlers', () => {
    // CKPT-EVT-010: Should call store.addCheckpoint on tracked event
    it('CKPT-EVT-010: tracked event triggers addCheckpoint', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      // Set up request registry mock to return conversationId
      mockRequestRegistry.getConversationId.mockReturnValue('conv_123')

      await subscribeToCheckpointEvents()

      // Get the handler that was registered
      const handler = registeredListeners.get('orion://checkpoint/tracked')
      expect(handler).toBeDefined()

      // Simulate event with payload
      await handler!({
        payload: {
          requestId: 'req_123',
          userMessageId: 'uuid-abc-123',
          timestamp: 1707000000000,
        },
      })

      // Should call addCheckpoint with correct args
      expect(mockCheckpointStore.addCheckpoint).toHaveBeenCalledWith('conv_123', {
        userMessageId: 'uuid-abc-123',
        timestamp: 1707000000000,
      })
    })

    // CKPT-EVT-011: Should extract conversationId from requestRegistry
    it('CKPT-EVT-011: resolves conversationId from requestId', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      // Set up request registry mock
      mockRequestRegistry.getConversationId.mockReturnValue('conv_from_registry')

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/tracked')

      await handler!({
        payload: {
          requestId: 'req_456',
          userMessageId: 'uuid-def-456',
          timestamp: 1707000000001,
        },
      })

      // Should have looked up conversationId from requestId
      expect(mockRequestRegistry.getConversationId).toHaveBeenCalledWith('req_456')

      // Should use the resolved conversationId
      expect(mockCheckpointStore.addCheckpoint).toHaveBeenCalledWith(
        'conv_from_registry',
        expect.any(Object)
      )
    })

    // CKPT-EVT-012: Should handle missing requestId gracefully
    it('CKPT-EVT-012: logs warning if requestId not in registry', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      // Set up request registry to return undefined (not found)
      mockRequestRegistry.getConversationId.mockReturnValue(undefined)

      // Spy on console.warn
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/tracked')

      await handler!({
        payload: {
          requestId: 'unknown_req',
          userMessageId: 'uuid-xyz',
          timestamp: 1707000000002,
        },
      })

      // Should NOT throw
      // Should log warning
      expect(warnSpy).toHaveBeenCalled()

      // Should NOT call addCheckpoint
      expect(mockCheckpointStore.addCheckpoint).not.toHaveBeenCalled()

      warnSpy.mockRestore()
    })

    // CKPT-EVT-013: Should update store on rewind-result event
    it('CKPT-EVT-013: rewind-result updates lastRewindResult', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/rewind-result')
      expect(handler).toBeDefined()

      await handler!({
        payload: {
          canRewind: true,
          filesChanged: ['src/a.ts', 'src/b.ts'],
          dryRun: false,
        },
      })

      expect(mockCheckpointStore.setLastRewindResult).toHaveBeenCalledWith({
        canRewind: true,
        filesChanged: ['src/a.ts', 'src/b.ts'],
        dryRun: false,
      })
    })

    // CKPT-EVT-014: Should set isRewinding=false on rewind-result
    it('CKPT-EVT-014: rewind-result clears rewinding state', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/rewind-result')

      await handler!({
        payload: {
          canRewind: true,
          filesChanged: [],
          dryRun: true,
        },
      })

      // Should clear rewinding state
      expect(mockCheckpointStore.setRewinding).toHaveBeenCalledWith(false)
    })

    // CKPT-EVT-015: Should set rewindError on failed rewind-result
    it('CKPT-EVT-015: rewind-result with error sets rewindError', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/rewind-result')

      await handler!({
        payload: {
          canRewind: false,
          error: 'No checkpoint found for message',
        },
      })

      expect(mockCheckpointStore.setRewindError).toHaveBeenCalledWith(
        'No checkpoint found for message'
      )
    })
  })

  // =============================================================================
  // Event Payload Validation Tests
  // =============================================================================

  describe('Event Payload Validation', () => {
    // CKPT-EVT-020: Should validate tracked event payload
    it('CKPT-EVT-020: validates userMessageId is present', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      mockRequestRegistry.getConversationId.mockReturnValue('conv_123')

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/tracked')

      // Event with missing userMessageId
      await handler!({
        payload: {
          requestId: 'req_123',
          // userMessageId missing!
          timestamp: 1707000000000,
        },
      })

      // Should log error
      expect(errorSpy).toHaveBeenCalled()

      // Should NOT store
      expect(mockCheckpointStore.addCheckpoint).not.toHaveBeenCalled()

      errorSpy.mockRestore()
    })

    // CKPT-EVT-021: Should handle malformed timestamp
    it('CKPT-EVT-021: handles non-numeric timestamp', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      mockRequestRegistry.getConversationId.mockReturnValue('conv_123')

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/tracked')

      // Event with string timestamp (malformed)
      await handler!({
        payload: {
          requestId: 'req_123',
          userMessageId: 'uuid-valid',
          timestamp: 'invalid-timestamp',
        },
      })

      // Should either convert to number or use Date.now()
      // Either way, addCheckpoint should be called with a numeric timestamp
      if (mockCheckpointStore.addCheckpoint.mock.calls.length > 0) {
        const callArgs = mockCheckpointStore.addCheckpoint.mock.calls[0]
        const checkpoint = callArgs[1]
        expect(typeof checkpoint.timestamp).toBe('number')
      }
    })

    // CKPT-EVT-022: Should validate rewind-result payload
    it('CKPT-EVT-022: validates canRewind is boolean', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/rewind-result')

      // Event with string canRewind (should be coerced or rejected)
      await handler!({
        payload: {
          canRewind: 'true', // String instead of boolean
          filesChanged: [],
        },
      })

      // Should handle gracefully - either coerce or handle error
      // Check that setLastRewindResult was called with boolean canRewind
      if (mockCheckpointStore.setLastRewindResult.mock.calls.length > 0) {
        const result = mockCheckpointStore.setLastRewindResult.mock.calls[0][0]
        expect(typeof result.canRewind).toBe('boolean')
      }
    })

    // CKPT-EVT-023: Should handle missing payload gracefully
    it('CKPT-EVT-023: handles missing payload', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/tracked')

      // Event with no payload
      await handler!({})

      // Should not throw, should log error
      expect(errorSpy).toHaveBeenCalled()

      errorSpy.mockRestore()
    })

    // CKPT-EVT-024: Should handle null payload gracefully
    it('CKPT-EVT-024: handles null payload', async () => {
      const { subscribeToCheckpointEvents } = await import('@/lib/ipc/checkpoint')

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await subscribeToCheckpointEvents()

      const handler = registeredListeners.get('orion://checkpoint/tracked')

      // Event with null payload
      await handler!({ payload: null })

      // Should not throw
      expect(errorSpy).toHaveBeenCalled()

      errorSpy.mockRestore()
    })
  })
})
