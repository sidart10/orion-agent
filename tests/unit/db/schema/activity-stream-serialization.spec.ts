/**
 * Activity Stream Serialization Tests
 * Epic: Activity Stream & Token Persistence
 *
 * TDD RED Phase - These tests verify serialization helpers that will be
 * added to src/db/schema/messages.ts for persisting activity streams.
 *
 * The helpers:
 * - serializeActivityStream(items: ActivityItem[]): string
 * - deserializeActivityStream(json: string | null): ActivityItem[] | null
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// These imports WILL FAIL - the functions don't exist yet
import {
  serializeActivityStream,
  deserializeActivityStream,
} from '@/db/schema/messages'
import type {
  ActivityItem,
  ThinkingItem,
  ToolItem,
  PermissionItem,
} from '@/components/chat/activity-types'

// =============================================================================
// Test Data Factories
// =============================================================================

function createThinkingItem(overrides: Partial<ThinkingItem> = {}): ThinkingItem {
  return {
    id: `think_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'thinking',
    timestamp: Date.now(),
    content: 'Let me analyze this...',
    isStreaming: false,
    ...overrides,
  }
}

function createToolItem(overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    id: `tool_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'tool',
    timestamp: Date.now(),
    name: 'Read',
    args: JSON.stringify({ path: '/file.ts' }),
    status: 'complete',
    result: { content: 'file contents' },
    isError: false,
    startedAt: Date.now() - 1000,
    completedAt: Date.now(),
    ...overrides,
  }
}

function createPermissionItem(overrides: Partial<PermissionItem> = {}): PermissionItem {
  return {
    id: `perm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'permission',
    timestamp: Date.now(),
    requestId: `req_${Math.random().toString(36).slice(2, 8)}`,
    toolName: 'Bash',
    input: { command: 'rm -rf /tmp/test' },
    dangerLevel: 'high',
    resolution: { decision: 'allow', timestamp: Date.now() },
    ...overrides,
  }
}

// =============================================================================
// serializeActivityStream Tests
// =============================================================================

describe('serializeActivityStream', () => {
  describe('Basic Serialization', () => {
    it('serializes empty array to "[]"', () => {
      const result = serializeActivityStream([])
      expect(result).toBe('[]')
    })

    it('serializes array with single thinking item', () => {
      const item = createThinkingItem({ id: 'think_1', content: 'Hello' })
      const result = serializeActivityStream([item])

      const parsed = JSON.parse(result)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].id).toBe('think_1')
      expect(parsed[0].type).toBe('thinking')
      expect(parsed[0].content).toBe('Hello')
    })

    it('serializes array with single tool item', () => {
      const item = createToolItem({ id: 'tool_1', name: 'Read' })
      const result = serializeActivityStream([item])

      const parsed = JSON.parse(result)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].id).toBe('tool_1')
      expect(parsed[0].type).toBe('tool')
      expect(parsed[0].name).toBe('Read')
    })

    it('serializes array with single permission item', () => {
      const item = createPermissionItem({ id: 'perm_1', toolName: 'Bash' })
      const result = serializeActivityStream([item])

      const parsed = JSON.parse(result)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].id).toBe('perm_1')
      expect(parsed[0].type).toBe('permission')
      expect(parsed[0].toolName).toBe('Bash')
    })
  })

  describe('Mixed Item Types', () => {
    it('serializes mixed array with all item types', () => {
      const items: ActivityItem[] = [
        createThinkingItem({ id: 'think_1', timestamp: 1000 }),
        createToolItem({ id: 'tool_1', timestamp: 2000 }),
        createPermissionItem({ id: 'perm_1', timestamp: 3000 }),
        createToolItem({ id: 'tool_2', timestamp: 4000 }),
        createThinkingItem({ id: 'think_2', timestamp: 5000 }),
      ]

      const result = serializeActivityStream(items)
      const parsed = JSON.parse(result)

      expect(parsed).toHaveLength(5)
      expect(parsed.map((i: ActivityItem) => i.type)).toEqual([
        'thinking',
        'tool',
        'permission',
        'tool',
        'thinking',
      ])
    })

    it('preserves item order during serialization', () => {
      const items: ActivityItem[] = [
        createThinkingItem({ id: 'first' }),
        createToolItem({ id: 'second' }),
        createPermissionItem({ id: 'third' }),
      ]

      const result = serializeActivityStream(items)
      const parsed = JSON.parse(result)

      expect(parsed.map((i: ActivityItem) => i.id)).toEqual(['first', 'second', 'third'])
    })
  })

  describe('Complex Data', () => {
    it('serializes tool result with nested objects', () => {
      const item = createToolItem({
        result: {
          files: [
            { path: '/a.ts', content: 'code' },
            { path: '/b.ts', content: 'more code' },
          ],
          metadata: { count: 2, success: true },
        },
      })

      const result = serializeActivityStream([item])
      const parsed = JSON.parse(result)

      expect(parsed[0].result.files).toHaveLength(2)
      expect(parsed[0].result.metadata.count).toBe(2)
    })

    it('serializes permission input with complex structure', () => {
      const item = createPermissionItem({
        input: {
          command: 'docker run -v /:/host alpine',
          env: { PATH: '/usr/bin', HOME: '/root' },
          options: ['--rm', '-it'],
        },
      })

      const result = serializeActivityStream([item])
      const parsed = JSON.parse(result)

      expect(parsed[0].input.options).toEqual(['--rm', '-it'])
    })

    it('handles unicode and special characters in content', () => {
      const item = createThinkingItem({
        content: 'Analyzing: 你好 🎉 \n\t "quoted" \\ backslash',
      })

      const result = serializeActivityStream([item])
      const parsed = JSON.parse(result)

      expect(parsed[0].content).toBe('Analyzing: 你好 🎉 \n\t "quoted" \\ backslash')
    })
  })

  describe('Edge Cases', () => {
    it('handles items with undefined optional fields', () => {
      const item = createToolItem({
        args: undefined,
        result: undefined,
        startedAt: undefined,
        completedAt: undefined,
      })

      const result = serializeActivityStream([item])
      expect(() => JSON.parse(result)).not.toThrow()
    })

    it('handles permission without resolution', () => {
      const item = createPermissionItem()
      delete (item as Partial<PermissionItem>).resolution

      const result = serializeActivityStream([item])
      const parsed = JSON.parse(result)

      expect(parsed[0].resolution).toBeUndefined()
    })

    it('handles large arrays (100 items)', () => {
      const items = Array.from({ length: 100 }, (_, i) =>
        i % 3 === 0
          ? createThinkingItem({ id: `think_${i}` })
          : i % 3 === 1
            ? createToolItem({ id: `tool_${i}` })
            : createPermissionItem({ id: `perm_${i}` })
      )

      const result = serializeActivityStream(items)
      const parsed = JSON.parse(result)

      expect(parsed).toHaveLength(100)
    })
  })
})

// =============================================================================
// deserializeActivityStream Tests
// =============================================================================

describe('deserializeActivityStream', () => {
  describe('Null and Empty Handling', () => {
    it('returns null for null input', () => {
      const result = deserializeActivityStream(null)
      expect(result).toBeNull()
    })

    it('returns empty array for "[]" input', () => {
      const result = deserializeActivityStream('[]')
      expect(result).toEqual([])
    })

    it('returns null for empty string', () => {
      const result = deserializeActivityStream('')
      expect(result).toBeNull()
    })
  })

  describe('Valid JSON Parsing', () => {
    it('deserializes thinking item correctly', () => {
      const json = JSON.stringify([
        {
          id: 'think_1',
          type: 'thinking',
          timestamp: 1234567890,
          content: 'Let me think...',
          isStreaming: false,
        },
      ])

      const result = deserializeActivityStream(json)

      expect(result).toHaveLength(1)
      expect(result![0].type).toBe('thinking')
      expect((result![0] as ThinkingItem).content).toBe('Let me think...')
    })

    it('deserializes tool item correctly', () => {
      const json = JSON.stringify([
        {
          id: 'tool_1',
          type: 'tool',
          timestamp: 1234567890,
          name: 'Read',
          args: '{"path":"/file.ts"}',
          status: 'complete',
          result: { content: 'file data' },
          isError: false,
        },
      ])

      const result = deserializeActivityStream(json)

      expect(result).toHaveLength(1)
      expect(result![0].type).toBe('tool')
      expect((result![0] as ToolItem).name).toBe('Read')
      expect((result![0] as ToolItem).status).toBe('complete')
    })

    it('deserializes permission item correctly', () => {
      const json = JSON.stringify([
        {
          id: 'perm_1',
          type: 'permission',
          timestamp: 1234567890,
          requestId: 'req_123',
          toolName: 'Bash',
          input: { command: 'ls' },
          dangerLevel: 'low',
          resolution: { decision: 'allow', timestamp: 1234567891 },
        },
      ])

      const result = deserializeActivityStream(json)

      expect(result).toHaveLength(1)
      expect(result![0].type).toBe('permission')
      expect((result![0] as PermissionItem).toolName).toBe('Bash')
      expect((result![0] as PermissionItem).resolution?.decision).toBe('allow')
    })
  })

  describe('Mixed Item Deserialization', () => {
    it('deserializes mixed array preserving order and types', () => {
      const items = [
        createThinkingItem({ id: 'think_1', timestamp: 1000 }),
        createToolItem({ id: 'tool_1', timestamp: 2000 }),
        createPermissionItem({ id: 'perm_1', timestamp: 3000 }),
      ]
      const json = JSON.stringify(items)

      const result = deserializeActivityStream(json)

      expect(result).toHaveLength(3)
      expect(result![0].id).toBe('think_1')
      expect(result![1].id).toBe('tool_1')
      expect(result![2].id).toBe('perm_1')
    })
  })

  describe('Round-Trip Consistency', () => {
    it('serialize then deserialize returns equivalent data', () => {
      const original: ActivityItem[] = [
        createThinkingItem({ id: 'think_1', content: 'Analysis' }),
        createToolItem({ id: 'tool_1', name: 'Grep' }),
        createPermissionItem({ id: 'perm_1', dangerLevel: 'medium' }),
      ]

      const serialized = serializeActivityStream(original)
      const deserialized = deserializeActivityStream(serialized)

      expect(deserialized).toHaveLength(3)
      expect(deserialized![0].id).toBe('think_1')
      expect((deserialized![0] as ThinkingItem).content).toBe('Analysis')
      expect((deserialized![1] as ToolItem).name).toBe('Grep')
      expect((deserialized![2] as PermissionItem).dangerLevel).toBe('medium')
    })

    it('preserves nested objects through round-trip', () => {
      const original = [
        createToolItem({
          result: { nested: { deeply: { value: 42 } } },
        }),
      ]

      const serialized = serializeActivityStream(original)
      const deserialized = deserializeActivityStream(serialized)

      expect((deserialized![0] as ToolItem).result).toEqual({
        nested: { deeply: { value: 42 } },
      })
    })
  })

  describe('Error Handling', () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    })

    afterEach(() => {
      consoleErrorSpy.mockRestore()
    })

    it('returns null for malformed JSON', () => {
      const result = deserializeActivityStream('not valid json')
      expect(result).toBeNull()
    })

    it('returns null for truncated JSON', () => {
      const result = deserializeActivityStream('[{"id":"test"')
      expect(result).toBeNull()
    })

    it('logs error for malformed JSON', () => {
      deserializeActivityStream('invalid')
      expect(consoleErrorSpy).toHaveBeenCalled()
    })

    it('returns null for non-array JSON (object)', () => {
      const result = deserializeActivityStream('{"id":"test"}')
      expect(result).toBeNull()
    })

    it('returns null for non-array JSON (string)', () => {
      const result = deserializeActivityStream('"just a string"')
      expect(result).toBeNull()
    })

    it('returns null for non-array JSON (number)', () => {
      const result = deserializeActivityStream('42')
      expect(result).toBeNull()
    })

    it('logs warning for non-array JSON', () => {
      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      deserializeActivityStream('{"id":"test"}')
      expect(consoleWarnSpy).toHaveBeenCalled()
      consoleWarnSpy.mockRestore()
    })
  })

  describe('Real-World Scenarios', () => {
    it('handles stream with incomplete tool (pending status)', () => {
      const json = JSON.stringify([
        createToolItem({
          status: 'pending',
          result: undefined,
          completedAt: undefined,
        }),
      ])

      const result = deserializeActivityStream(json)

      expect(result).toHaveLength(1)
      expect((result![0] as ToolItem).status).toBe('pending')
    })

    it('handles stream with cancelled tool', () => {
      const json = JSON.stringify([
        createToolItem({
          status: 'cancelled',
          result: undefined,
        }),
      ])

      const result = deserializeActivityStream(json)

      expect(result).toHaveLength(1)
      expect((result![0] as ToolItem).status).toBe('cancelled')
    })

    it('handles stream with error tool', () => {
      const json = JSON.stringify([
        createToolItem({
          status: 'error',
          isError: true,
          result: { error: 'File not found' },
        }),
      ])

      const result = deserializeActivityStream(json)

      expect(result).toHaveLength(1)
      expect((result![0] as ToolItem).isError).toBe(true)
    })

    it('handles stream with unresolved permission', () => {
      const item = createPermissionItem()
      delete (item as Partial<PermissionItem>).resolution
      const json = JSON.stringify([item])

      const result = deserializeActivityStream(json)

      expect(result).toHaveLength(1)
      expect((result![0] as PermissionItem).resolution).toBeUndefined()
    })

    it('handles stream from interrupted session (isStreaming: true)', () => {
      const json = JSON.stringify([
        createThinkingItem({ isStreaming: true, content: 'Let me thi' }),
      ])

      const result = deserializeActivityStream(json)

      expect(result).toHaveLength(1)
      expect((result![0] as ThinkingItem).isStreaming).toBe(true)
    })
  })
})
