/**
 * ChatEventBuffer Tests
 * TIGER Race Condition Fix: Event buffering system
 *
 * This buffer solves the race condition where Tauri events are emitted
 * before listeners are registered. Events are buffered until setReady()
 * is called, then flushed in order.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  ChatEventBuffer,
  type BufferedEvent,
} from '@/lib/ipc/event-buffer'
import type {
  MessageStartEvent,
  MessageChunkEvent,
  ToolStartEvent,
  ToolCompleteEvent,
  SessionCompleteEvent,
  SessionErrorEvent,
  ChatEventHandlers,
} from '@/lib/ipc/chat'
import {
  requestRegistry,
  resetRequestRegistry,
} from '@/lib/ipc/request-registry'

describe('ChatEventBuffer', () => {
  let buffer: ChatEventBuffer
  let handlers: ChatEventHandlers

  // Mock handlers for each event type
  const mockOnMessageStart = vi.fn()
  const mockOnMessageChunk = vi.fn()
  const mockOnToolStart = vi.fn()
  const mockOnToolComplete = vi.fn()
  const mockOnSessionComplete = vi.fn()
  const mockOnError = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()

    handlers = {
      onMessageStart: mockOnMessageStart,
      onMessageChunk: mockOnMessageChunk,
      onToolStart: mockOnToolStart,
      onToolComplete: mockOnToolComplete,
      onSessionComplete: mockOnSessionComplete,
      onError: mockOnError,
    }

    buffer = new ChatEventBuffer(handlers)
  })

  // ===========================================================================
  // Core Functionality
  // ===========================================================================

  describe('core functionality', () => {
    it('should buffer events before ready', () => {
      const event: MessageStartEvent = {
        requestId: 'req_123',
        messageId: 'msg_456',
      }

      // Buffer an event before calling setReady
      buffer.push('orion://message/start', event)

      // Handler should NOT be called yet
      expect(mockOnMessageStart).not.toHaveBeenCalled()

      // Buffer should contain the event
      expect(buffer.getBufferSize()).toBe(1)
    })

    it('should deliver events immediately after ready', () => {
      const event: MessageStartEvent = {
        requestId: 'req_123',
        messageId: 'msg_456',
      }

      // Set current request and mark ready FIRST
      buffer.setCurrentRequest('req_123')
      buffer.setReady()

      // Now push event - should deliver immediately
      buffer.push('orion://message/start', event)

      expect(mockOnMessageStart).toHaveBeenCalledWith(event)
      expect(buffer.getBufferSize()).toBe(0)
    })

    it('should flush buffer in order when setReady is called', () => {
      const callOrder: string[] = []

      handlers.onMessageStart = (e) => callOrder.push(`start:${e.messageId}`)
      handlers.onMessageChunk = (e) => callOrder.push(`chunk:${e.content}`)
      handlers.onToolStart = (e) => callOrder.push(`tool:${e.name}`)

      buffer = new ChatEventBuffer(handlers)
      buffer.setCurrentRequest('req_123')

      // Push events in specific order
      buffer.push('orion://message/start', {
        requestId: 'req_123',
        messageId: 'msg_1',
      } as MessageStartEvent)

      buffer.push('orion://message/chunk', {
        requestId: 'req_123',
        type: 'text',
        content: 'Hello',
        isPartial: true,
      } as MessageChunkEvent)

      buffer.push('orion://tool/start', {
        requestId: 'req_123',
        toolId: 'tool_1',
        name: 'Bash',
        input: {},
      } as ToolStartEvent)

      // Verify nothing delivered yet
      expect(callOrder).toHaveLength(0)

      // Now flush
      buffer.setReady()

      // Should be delivered in FIFO order
      expect(callOrder).toEqual(['start:msg_1', 'chunk:Hello', 'tool:Bash'])
    })
  })

  // ===========================================================================
  // TIGER-1: Request ID Filtering
  // ===========================================================================

  describe('request ID filtering (TIGER-1)', () => {
    it('should set current request ID with setCurrentRequest', () => {
      buffer.setCurrentRequest('req_abc')

      expect(buffer.getCurrentRequestId()).toBe('req_abc')
    })

    it('should drop events from non-current requests', () => {
      buffer.setCurrentRequest('req_current')
      buffer.setReady()

      // Event from different request
      const staleEvent: MessageChunkEvent = {
        requestId: 'req_old',
        type: 'text',
        content: 'Stale message',
        isPartial: false,
      }

      // Event from current request
      const currentEvent: MessageChunkEvent = {
        requestId: 'req_current',
        type: 'text',
        content: 'Current message',
        isPartial: false,
      }

      buffer.push('orion://message/chunk', staleEvent)
      buffer.push('orion://message/chunk', currentEvent)

      // Only current request event should be delivered
      expect(mockOnMessageChunk).toHaveBeenCalledTimes(1)
      expect(mockOnMessageChunk).toHaveBeenCalledWith(currentEvent)
    })

    it('should clear stale events when setCurrentRequest is called with new ID', () => {
      buffer.setCurrentRequest('req_old')

      // Buffer events for old request
      buffer.push('orion://message/chunk', {
        requestId: 'req_old',
        type: 'text',
        content: 'Old message',
        isPartial: false,
      } as MessageChunkEvent)

      expect(buffer.getBufferSize()).toBe(1)

      // Switch to new request - should clear old events
      buffer.setCurrentRequest('req_new')

      expect(buffer.getBufferSize()).toBe(0)
      expect(buffer.getCurrentRequestId()).toBe('req_new')

      // Now set ready and verify old event was NOT delivered
      buffer.setReady()

      expect(mockOnMessageChunk).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // TIGER-6: Destroyed State
  // ===========================================================================

  describe('destroyed state (TIGER-6)', () => {
    it('should reject events after reset (TIGER-6)', () => {
      buffer.setCurrentRequest('req_123')
      buffer.setReady()

      // Reset the buffer
      buffer.reset()

      // Try to push event after reset
      buffer.push('orion://message/chunk', {
        requestId: 'req_123',
        type: 'text',
        content: 'Should be rejected',
        isPartial: false,
      } as MessageChunkEvent)

      // Event should NOT be delivered
      expect(mockOnMessageChunk).not.toHaveBeenCalled()

      // Buffer should remain empty
      expect(buffer.getBufferSize()).toBe(0)

      // isDestroyed should be true
      expect(buffer.isDestroyed()).toBe(true)
    })

    it('should resurrect buffer when setCurrentRequest called after reset', () => {
      buffer.setCurrentRequest('req_old')
      buffer.setReady()
      buffer.reset()

      expect(buffer.isDestroyed()).toBe(true)

      // Resurrect by setting new request
      buffer.setCurrentRequest('req_new')

      expect(buffer.isDestroyed()).toBe(false)
      expect(buffer.getCurrentRequestId()).toBe('req_new')

      // Should work again - buffer first, then deliver on setReady
      buffer.push('orion://message/chunk', {
        requestId: 'req_new',
        type: 'text',
        content: 'Resurrected',
        isPartial: false,
      } as MessageChunkEvent)

      // Need to set ready again after resurrection
      buffer.setReady()

      expect(mockOnMessageChunk).toHaveBeenCalledWith(
        expect.objectContaining({ content: 'Resurrected' })
      )
    })
  })

  // ===========================================================================
  // Edge Cases
  // ===========================================================================

  describe('edge cases', () => {
    it('should drop oldest event when buffer exceeds MAX_BUFFER_SIZE', () => {
      buffer.setCurrentRequest('req_123')

      // Get the max buffer size
      const maxSize = ChatEventBuffer.MAX_BUFFER_SIZE

      // Fill buffer to capacity + 1
      for (let i = 0; i <= maxSize; i++) {
        buffer.push('orion://message/chunk', {
          requestId: 'req_123',
          type: 'text',
          content: `Message ${i}`,
          isPartial: true,
        } as MessageChunkEvent)
      }

      // Buffer should not exceed max size
      expect(buffer.getBufferSize()).toBe(maxSize)

      // When flushed, first message should be dropped
      buffer.setReady()

      // First call should be Message 1, not Message 0
      expect(mockOnMessageChunk).toHaveBeenCalledTimes(maxSize)
      expect(mockOnMessageChunk.mock.calls[0][0].content).toBe('Message 1')
    })

    it('should deliver all 6 event types correctly', () => {
      buffer.setCurrentRequest('req_123')

      // Push all 6 event types
      buffer.push('orion://message/start', {
        requestId: 'req_123',
        messageId: 'msg_1',
      } as MessageStartEvent)

      buffer.push('orion://message/chunk', {
        requestId: 'req_123',
        type: 'text',
        content: 'Hello',
        isPartial: false,
      } as MessageChunkEvent)

      buffer.push('orion://tool/start', {
        requestId: 'req_123',
        toolId: 'tool_1',
        name: 'Bash',
        input: { command: 'ls' },
      } as ToolStartEvent)

      buffer.push('orion://tool/complete', {
        requestId: 'req_123',
        toolId: 'tool_1',
        result: 'file.txt',
        isError: false,
      } as ToolCompleteEvent)

      buffer.push('orion://session/complete', {
        requestId: 'req_123',
        sessionId: 'sess_1',
        costUsd: 0.01,
        tokenCount: 100,
        durationMs: 500,
      } as SessionCompleteEvent)

      buffer.push('orion://session/error', {
        requestId: 'req_123',
        code: 'TEST_ERROR',
        message: 'Test error message',
        recoverable: true,
      } as SessionErrorEvent)

      // Flush
      buffer.setReady()

      // All handlers should be called
      expect(mockOnMessageStart).toHaveBeenCalledTimes(1)
      expect(mockOnMessageChunk).toHaveBeenCalledTimes(1)
      expect(mockOnToolStart).toHaveBeenCalledTimes(1)
      expect(mockOnToolComplete).toHaveBeenCalledTimes(1)
      expect(mockOnSessionComplete).toHaveBeenCalledTimes(1)
      expect(mockOnError).toHaveBeenCalledTimes(1)

      // Verify payloads
      expect(mockOnMessageStart).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: 'msg_1' })
      )
      expect(mockOnToolStart).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Bash' })
      )
      expect(mockOnSessionComplete).toHaveBeenCalledWith(
        expect.objectContaining({ costUsd: 0.01 })
      )
      expect(mockOnError).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'TEST_ERROR' })
      )
    })

    it('should not throw when delivering to missing handlers', () => {
      // Create buffer with only some handlers
      const partialHandlers: ChatEventHandlers = {
        onMessageStart: mockOnMessageStart,
        // Other handlers are undefined
      }

      buffer = new ChatEventBuffer(partialHandlers)
      buffer.setCurrentRequest('req_123')

      // Push events for handlers that don't exist
      buffer.push('orion://message/chunk', {
        requestId: 'req_123',
        type: 'text',
        content: 'Hello',
        isPartial: false,
      } as MessageChunkEvent)

      buffer.push('orion://tool/start', {
        requestId: 'req_123',
        toolId: 'tool_1',
        name: 'Bash',
        input: {},
      } as ToolStartEvent)

      // This should not throw
      expect(() => buffer.setReady()).not.toThrow()

      // Only the existing handler should be called for message/start
      expect(mockOnMessageChunk).not.toHaveBeenCalled() // Not in partialHandlers
    })

    it('should handle unknown event types gracefully', () => {
      buffer.setCurrentRequest('req_123')

      // Push an unknown event type
      buffer.push('orion://unknown/event' as any, {
        requestId: 'req_123',
        someField: 'value',
      })

      // Should not throw when flushing
      expect(() => buffer.setReady()).not.toThrow()

      // No handlers should be called
      expect(mockOnMessageStart).not.toHaveBeenCalled()
      expect(mockOnMessageChunk).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // BufferedEvent Type Tests
  // ===========================================================================

  describe('BufferedEvent type', () => {
    it('should have correct structure for buffered events', () => {
      buffer.setCurrentRequest('req_123')

      buffer.push('orion://message/start', {
        requestId: 'req_123',
        messageId: 'msg_1',
      } as MessageStartEvent)

      // Access internal buffer for type verification (implementation detail)
      const bufferedEvents = buffer.getBufferedEvents()

      expect(bufferedEvents).toHaveLength(1)
      expect(bufferedEvents[0]).toMatchObject({
        eventType: 'orion://message/start',
        payload: {
          requestId: 'req_123',
          messageId: 'msg_1',
        },
        timestamp: expect.any(Number),
      })
    })
  })

  // ===========================================================================
  // Event Buffer Validation (Task 8)
  // ===========================================================================

  describe('setCurrentRequest validation', () => {
    afterEach(() => {
      // Clean up registry state after each test
      resetRequestRegistry()
    })

    it('should accept validation options parameter', () => {
      // Basic test that options parameter is accepted
      expect(() => {
        buffer.setCurrentRequest('req_123', 'session_abc', { validate: false })
      }).not.toThrow()
    })

    it('should log warning when requestId not found in registry with validate: true', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      // Call with validation enabled - requestId 'req_unknown' won't exist in registry
      buffer.setCurrentRequest('req_unknown', 'session_abc', { validate: true })

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('req_unknown not found in registry')
      )

      warnSpy.mockRestore()
    })

    it('should log warning when sessionId mismatches registry with validate: true', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      // Register a mapping in the registry first
      requestRegistry.register('req_registered', 'session_original')

      // Call with different sessionId - should warn about mismatch
      buffer.setCurrentRequest('req_registered', 'session_different', { validate: true })

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('sessionId mismatch')
      )

      warnSpy.mockRestore()
    })

    it('should not log warning when validate is false or omitted', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      // Call without validation - no warning expected
      buffer.setCurrentRequest('req_unknown', 'session_abc')
      buffer.setCurrentRequest('req_another', 'session_xyz', { validate: false })

      // No validation warnings should appear
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('not found in registry')
      )
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('sessionId mismatch')
      )

      warnSpy.mockRestore()
    })

    it('should not block operation when validation fails', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      // Validation should warn but still set the request ID
      buffer.setCurrentRequest('req_invalid', 'session_abc', { validate: true })

      // Request ID should still be set (non-blocking)
      expect(buffer.getCurrentRequestId()).toBe('req_invalid')

      warnSpy.mockRestore()
    })

    it('should not warn when requestId exists and sessionId matches', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      // Register matching mapping
      requestRegistry.register('req_valid', 'session_valid')

      // Validate with matching sessionId - no warning
      buffer.setCurrentRequest('req_valid', 'session_valid', { validate: true })

      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('not found in registry')
      )
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('sessionId mismatch')
      )

      warnSpy.mockRestore()
    })

    it('should work without sessionId parameter (backward compatible)', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      // Register a mapping
      requestRegistry.register('req_exists', 'session_abc')

      // Call with validate but no sessionId - only checks existence
      buffer.setCurrentRequest('req_exists', undefined, { validate: true })

      // Should not warn since requestId exists
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('not found in registry')
      )

      warnSpy.mockRestore()
    })
  })

  // ===========================================================================
  // State Transition Tests
  // ===========================================================================

  describe('state transitions', () => {
    it('should transition from buffering to ready', () => {
      expect(buffer.isReady()).toBe(false)

      buffer.setReady()

      expect(buffer.isReady()).toBe(true)
    })

    it('should go back to buffering after reset and resurrection', () => {
      buffer.setCurrentRequest('req_1')
      buffer.setReady()

      expect(buffer.isReady()).toBe(true)

      buffer.reset()

      expect(buffer.isDestroyed()).toBe(true)

      buffer.setCurrentRequest('req_2')

      expect(buffer.isDestroyed()).toBe(false)
      expect(buffer.isReady()).toBe(false) // Back to buffering state
    })

    it('should not allow setReady when destroyed', () => {
      buffer.reset()

      // setReady should be a no-op when destroyed
      buffer.setReady()

      expect(buffer.isReady()).toBe(false)
      expect(buffer.isDestroyed()).toBe(true)
    })
  })
})
