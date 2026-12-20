/**
 * StreamingSession Activity Stream Restore - Backward Compatibility Tests
 * Phase 5: Activity Stream & Token Persistence
 *
 * Tests that sessions created before the activity_stream column was added
 * can still be loaded without errors.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { StreamingSession } from '@/lib/sdk/streaming-session'

// Mock Tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}))

// Mock Tauri event listener
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockImplementation(() => Promise.resolve(() => {})),
}))

describe('StreamingSession restoreActivityStream Backward Compatibility (Phase 5)', () => {
  let session: StreamingSession
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    session = new StreamingSession('session_123', 'conv_456')
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    session.destroy()
    consoleWarnSpy.mockRestore()
  })

  // ===========================================================================
  // Null/Undefined Handling (Old sessions without activity_stream)
  // ===========================================================================

  describe('null/undefined handling (old sessions)', () => {
    it('should handle null activity_stream gracefully', () => {
      expect(() => {
        session.restoreActivityStream(null)
      }).not.toThrow()

      // Should not log any warnings for null
      expect(consoleWarnSpy).not.toHaveBeenCalled()
    })

    it('should handle undefined activity_stream gracefully', () => {
      expect(() => {
        session.restoreActivityStream(undefined)
      }).not.toThrow()

      // Should not log any warnings for undefined
      expect(consoleWarnSpy).not.toHaveBeenCalled()
    })

    it('should handle empty string activity_stream gracefully', () => {
      expect(() => {
        session.restoreActivityStream('')
      }).not.toThrow()

      // Empty string is falsy, so no warnings
      expect(consoleWarnSpy).not.toHaveBeenCalled()
    })

    it('should not modify activity stream when given null', () => {
      const snapshotBefore = session.getSnapshot()
      const streamBefore = snapshotBefore.context.activityStream

      session.restoreActivityStream(null)

      const snapshotAfter = session.getSnapshot()
      expect(snapshotAfter.context.activityStream).toEqual(streamBefore)
    })
  })

  // ===========================================================================
  // Corrupted Data Handling (Edge cases from storage/migration issues)
  // ===========================================================================

  describe('corrupted data handling', () => {
    it('should handle invalid JSON gracefully', () => {
      expect(() => {
        session.restoreActivityStream('not valid json {{{')
      }).not.toThrow()

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        '[WARN] [StreamingSession] restoreActivityStream: JSON parse error:',
        expect.any(Error)
      )
    })

    it('should handle JSON object (not array) gracefully', () => {
      expect(() => {
        session.restoreActivityStream('{"type": "thinking"}')
      }).not.toThrow()

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        '[WARN] [StreamingSession] restoreActivityStream: parsed value is not an array'
      )
    })

    it('should handle JSON string (not array) gracefully', () => {
      expect(() => {
        session.restoreActivityStream('"just a string"')
      }).not.toThrow()

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        '[WARN] [StreamingSession] restoreActivityStream: parsed value is not an array'
      )
    })

    it('should handle JSON number gracefully', () => {
      expect(() => {
        session.restoreActivityStream('42')
      }).not.toThrow()

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        '[WARN] [StreamingSession] restoreActivityStream: parsed value is not an array'
      )
    })

    it('should handle JSON null gracefully', () => {
      expect(() => {
        session.restoreActivityStream('null')
      }).not.toThrow()

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        '[WARN] [StreamingSession] restoreActivityStream: parsed value is not an array'
      )
    })
  })

  // ===========================================================================
  // Valid Data Handling
  // ===========================================================================

  describe('valid activity stream data', () => {
    it('should restore empty array', () => {
      expect(() => {
        session.restoreActivityStream('[]')
      }).not.toThrow()

      expect(consoleWarnSpy).not.toHaveBeenCalled()

      const snapshot = session.getSnapshot()
      expect(snapshot.context.activityStream).toEqual([])
    })

    it('should restore array with thinking item', () => {
      const items = [
        {
          id: 'think_1',
          type: 'thinking',
          timestamp: Date.now(),
          content: 'Analyzing...',
          isStreaming: false,
        },
      ]

      session.restoreActivityStream(JSON.stringify(items))

      expect(consoleWarnSpy).not.toHaveBeenCalled()

      const snapshot = session.getSnapshot()
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect(snapshot.context.activityStream[0].type).toBe('thinking')
    })

    it('should restore array with tool item', () => {
      const items = [
        {
          id: 'tool_1',
          type: 'tool',
          timestamp: Date.now(),
          name: 'Read',
          args: '{}',
          status: 'complete',
          result: { content: 'file contents' },
          isError: false,
        },
      ]

      session.restoreActivityStream(JSON.stringify(items))

      expect(consoleWarnSpy).not.toHaveBeenCalled()

      const snapshot = session.getSnapshot()
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect(snapshot.context.activityStream[0].type).toBe('tool')
    })

    it('should restore array with mixed items', () => {
      const items = [
        { id: 'think_1', type: 'thinking', timestamp: 1000, content: 'Thinking...', isStreaming: false },
        { id: 'tool_1', type: 'tool', timestamp: 2000, name: 'Bash', status: 'complete' },
        { id: 'perm_1', type: 'permission', timestamp: 3000, toolName: 'Write', dangerLevel: 'medium' },
      ]

      session.restoreActivityStream(JSON.stringify(items))

      const snapshot = session.getSnapshot()
      expect(snapshot.context.activityStream).toHaveLength(3)
      expect(snapshot.context.activityStream.map((i) => i.type)).toEqual([
        'thinking',
        'tool',
        'permission',
      ])
    })
  })

  // ===========================================================================
  // Migration Scenario Tests
  // ===========================================================================

  describe('migration scenarios', () => {
    it('should work when message has no activityStream field at all', () => {
      // Simulates a message from before the migration
      const oldMessage = {
        id: 'msg_1',
        role: 'assistant',
        content: 'Hello!',
        createdAt: '2026-01-15T00:00:00Z',
        // No activityStream field
      }

      // The wrapper checks lastAssistantMsg?.activityStream
      // If activityStream is undefined, restoreActivityStream won't be called
      // But if it is called with undefined, it should handle it
      const activityStream = (oldMessage as { activityStream?: string }).activityStream

      expect(() => {
        session.restoreActivityStream(activityStream)
      }).not.toThrow()
    })

    it('should preserve existing context when given null', () => {
      // First restore some valid items
      const items = [{ id: 'think_1', type: 'thinking', timestamp: 1000, content: 'Test', isStreaming: false }]
      session.restoreActivityStream(JSON.stringify(items))

      const snapshotBefore = session.getSnapshot()
      expect(snapshotBefore.context.activityStream).toHaveLength(1)

      // Now call with null (simulating re-load of same session)
      session.restoreActivityStream(null)

      // Should NOT clear the existing stream
      const snapshotAfter = session.getSnapshot()
      expect(snapshotAfter.context.activityStream).toHaveLength(1)
    })
  })
})
