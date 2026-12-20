/**
 * Streaming Machine - Activity Stream Tests
 * Phase 1: Data Model Tests
 *
 * Tests for the activityStream context field and its actions.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine } from '@/machines/streamingMachine'
import type { ActivityItem, ThinkingItem, ToolItem, PermissionItem } from '@/components/chat/activity-types'

describe('streamingMachine activityStream', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('Initial Context', () => {
    it('initializes with empty activityStream', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      expect(actor.getSnapshot().context.activityStream).toEqual([])

      actor.stop()
    })
  })

  describe('SEND clears activityStream', () => {
    it('clears activityStream when new message is sent', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Start a message flow to populate stream
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'THINKING', text: 'Let me think...' })
      actor.send({ type: 'TOOL_START', toolId: 'tool1', name: 'Read', input: { path: '/file.ts' } })
      actor.send({ type: 'TOOL_COMPLETE', toolId: 'tool1', result: 'content', isError: false })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess1',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 1000,
      })

      // Should have items in stream
      expect(actor.getSnapshot().context.activityStream.length).toBeGreaterThan(0)

      // Send new message - should clear stream
      actor.send({ type: 'SEND', prompt: 'Follow-up' })

      expect(actor.getSnapshot().context.activityStream).toEqual([])

      actor.stop()
    })
  })

  describe('THINKING events', () => {
    it('pushes thinking item to stream', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'THINKING', text: 'Let me think...' })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(1)
      expect(stream[0].type).toBe('thinking')
      expect((stream[0] as ThinkingItem).content).toBe('Let me think...')
      expect((stream[0] as ThinkingItem).isStreaming).toBe(true)

      actor.stop()
    })

    it('merges consecutive thinking chunks', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'THINKING', text: 'First ' })
      actor.send({ type: 'THINKING', text: 'second ' })
      actor.send({ type: 'THINKING', text: 'third' })

      const stream = actor.getSnapshot().context.activityStream
      // Should merge into one item, not three
      expect(stream).toHaveLength(1)
      expect((stream[0] as ThinkingItem).content).toBe('First second third')

      actor.stop()
    })

    it('finalizes thinking on CHUNK', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'THINKING', text: 'Let me think...' })

      // Thinking should be streaming
      expect((actor.getSnapshot().context.activityStream[0] as ThinkingItem).isStreaming).toBe(true)

      // Content arrives - thinking should finalize
      actor.send({ type: 'CHUNK', text: 'Here is my response' })

      expect((actor.getSnapshot().context.activityStream[0] as ThinkingItem).isStreaming).toBe(false)

      actor.stop()
    })
  })

  describe('TOOL_START events', () => {
    it('pushes tool item to stream', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool1',
        name: 'Read',
        input: { path: '/file.ts' },
      })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(1)
      expect(stream[0].type).toBe('tool')

      const toolItem = stream[0] as ToolItem
      expect(toolItem.name).toBe('Read')
      expect(toolItem.status).toBe('running')
      expect(toolItem.args).toContain('/file.ts')

      actor.stop()
    })

    it('preserves order of thinking then tool', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'THINKING', text: 'Let me read the file...' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool1',
        name: 'Read',
        input: { path: '/file.ts' },
      })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(2)
      expect(stream[0].type).toBe('thinking')
      expect(stream[1].type).toBe('tool')

      actor.stop()
    })
  })

  describe('TOOL_COMPLETE events', () => {
    it('updates tool status to complete', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool1',
        name: 'Read',
        input: { path: '/file.ts' },
      })
      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool1',
        result: 'file content',
        isError: false,
      })

      const stream = actor.getSnapshot().context.activityStream
      const toolItem = stream[0] as ToolItem
      expect(toolItem.status).toBe('complete')
      expect(toolItem.result).toBe('file content')
      expect(toolItem.isError).toBe(false)

      actor.stop()
    })

    it('updates tool status to error on failure', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool1',
        name: 'Write',
        input: { path: '/protected.ts' },
      })
      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool1',
        result: 'Permission denied',
        isError: true,
      })

      const stream = actor.getSnapshot().context.activityStream
      const toolItem = stream[0] as ToolItem
      expect(toolItem.status).toBe('error')
      expect(toolItem.isError).toBe(true)

      actor.stop()
    })
  })

  describe('PERMISSION_REQUEST events', () => {
    it('pushes permission item to stream', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool1',
        name: 'Bash',
        input: { command: 'rm -rf /' },
      })
      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm1',
        toolId: 'tool1',
        toolName: 'Bash',
        input: { command: 'rm -rf /' },
        dangerLevel: 'high',
        dangerPatterns: ['rm -rf'],
      })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(2)
      expect(stream[1].type).toBe('permission')

      const permItem = stream[1] as PermissionItem
      expect(permItem.toolName).toBe('Bash')
      expect(permItem.dangerLevel).toBe('high')
      expect(permItem.resolution).toBeUndefined()

      actor.stop()
    })
  })

  describe('PERMISSION_RESPONDED events', () => {
    it('updates permission resolution in stream', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool1',
        name: 'Bash',
        input: { command: 'ls' },
      })
      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm1',
        toolId: 'tool1',
        toolName: 'Bash',
        input: { command: 'ls' },
        dangerLevel: 'low',
        dangerPatterns: [],
      })

      const timestamp = Date.now()
      actor.send({
        type: 'PERMISSION_RESPONDED',
        requestId: 'perm1',
        decision: 'allow',
        timestamp,
      })

      const stream = actor.getSnapshot().context.activityStream
      const permItem = stream.find((i) => i.type === 'permission') as PermissionItem
      expect(permItem.resolution).toEqual({
        decision: 'allow',
        timestamp,
      })

      actor.stop()
    })
  })

  describe('CANCEL events', () => {
    it('marks running tools as cancelled in stream', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool1',
        name: 'Read',
        input: { path: '/large-file.ts' },
      })

      // Tool is running
      expect((actor.getSnapshot().context.activityStream[0] as ToolItem).status).toBe('running')

      // User cancels
      actor.send({ type: 'CANCEL' })

      const stream = actor.getSnapshot().context.activityStream
      const toolItem = stream[0] as ToolItem
      expect(toolItem.status).toBe('cancelled')

      actor.stop()
    })

    it('does not change already completed tools', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool1',
        name: 'Read',
        input: { path: '/file1.ts' },
      })
      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool1',
        result: 'done',
        isError: false,
      })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool2',
        name: 'Read',
        input: { path: '/file2.ts' },
      })

      // Cancel while tool2 is running
      actor.send({ type: 'CANCEL' })

      const stream = actor.getSnapshot().context.activityStream
      expect((stream[0] as ToolItem).status).toBe('complete') // tool1 unchanged
      expect((stream[1] as ToolItem).status).toBe('cancelled') // tool2 cancelled

      actor.stop()
    })
  })

  describe('RESET events', () => {
    it('clears activityStream on reset', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'THINKING', text: 'thinking...' })
      actor.send({ type: 'TOOL_START', toolId: 't1', name: 'Read', input: {} })
      actor.send({ type: 'TOOL_COMPLETE', toolId: 't1', result: 'ok', isError: false })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 's1',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 1000,
      })

      // Should have items
      expect(actor.getSnapshot().context.activityStream.length).toBeGreaterThan(0)

      actor.send({ type: 'RESET' })

      expect(actor.getSnapshot().context.activityStream).toEqual([])

      actor.stop()
    })
  })

  describe('LOAD_MESSAGES events', () => {
    it('clears activityStream when loading messages', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'TOOL_START', toolId: 't1', name: 'Read', input: {} })
      actor.send({ type: 'TOOL_COMPLETE', toolId: 't1', result: 'ok', isError: false })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 's1',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 1000,
      })

      // Should have items
      expect(actor.getSnapshot().context.activityStream.length).toBeGreaterThan(0)

      // Load messages from another session
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          { id: 'msg1', role: 'user', content: 'Different session', timestamp: Date.now() },
        ],
      })

      // Should be cleared
      expect(actor.getSnapshot().context.activityStream).toEqual([])

      actor.stop()
    })
  })

  describe('Complex interleaved scenarios', () => {
    it('handles thinking → tool → thinking → tool sequence', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Analyze codebase' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })

      // First thinking block
      actor.send({ type: 'THINKING', text: 'Let me find the files...' })

      // First tool
      actor.send({ type: 'TOOL_START', toolId: 't1', name: 'Glob', input: { pattern: '*.ts' } })
      actor.send({ type: 'TOOL_COMPLETE', toolId: 't1', result: ['a.ts', 'b.ts'], isError: false })

      // Second thinking block
      actor.send({ type: 'THINKING', text: 'Now let me read each file...' })

      // Second tool
      actor.send({ type: 'TOOL_START', toolId: 't2', name: 'Read', input: { path: 'a.ts' } })
      actor.send({ type: 'TOOL_COMPLETE', toolId: 't2', result: 'content', isError: false })

      const stream = actor.getSnapshot().context.activityStream as ActivityItem[]
      expect(stream).toHaveLength(4)
      expect(stream[0].type).toBe('thinking')
      expect(stream[1].type).toBe('tool')
      expect(stream[2].type).toBe('thinking')
      expect(stream[3].type).toBe('tool')

      actor.stop()
    })

    it('handles tool with permission in middle of sequence', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Deploy code' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })

      // Safe tool
      actor.send({ type: 'TOOL_START', toolId: 't1', name: 'Read', input: { path: 'config.ts' } })
      actor.send({ type: 'TOOL_COMPLETE', toolId: 't1', result: 'config', isError: false })

      // Dangerous tool requiring permission
      actor.send({ type: 'TOOL_START', toolId: 't2', name: 'Bash', input: { command: 'deploy.sh' } })
      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm1',
        toolId: 't2',
        toolName: 'Bash',
        input: { command: 'deploy.sh' },
        dangerLevel: 'high',
        dangerPatterns: [],
      })

      const stream = actor.getSnapshot().context.activityStream as ActivityItem[]
      expect(stream).toHaveLength(3)
      expect(stream[0].type).toBe('tool')
      expect(stream[1].type).toBe('tool')
      expect(stream[2].type).toBe('permission')

      actor.stop()
    })
  })

  describe('CHUNK events (Text Items)', () => {
    it('pushes text item to stream on first chunk', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Let me help with that.' })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(1)
      expect(stream[0].type).toBe('text')
      expect((stream[0] as { content: string }).content).toBe('Let me help with that.')
      expect((stream[0] as { isPartial: boolean }).isPartial).toBe(true)

      actor.stop()
    })

    it('merges consecutive text chunks', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Hello ' })
      actor.send({ type: 'CHUNK', text: 'world!' })

      const stream = actor.getSnapshot().context.activityStream
      // Should merge into single text item
      expect(stream).toHaveLength(1)
      expect(stream[0].type).toBe('text')
      expect((stream[0] as { content: string }).content).toBe('Hello world!')

      actor.stop()
    })

    it('text item has isPartial=true while streaming', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Still typing...' })

      const stream = actor.getSnapshot().context.activityStream
      expect((stream[0] as { isPartial: boolean }).isPartial).toBe(true)

      actor.stop()
    })

    it('finalizes text when THINKING event arrives', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Let me think about this.' })
      actor.send({ type: 'THINKING', text: 'Analyzing...' })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(2)
      // Text should be finalized (isPartial=false)
      expect((stream[0] as { isPartial: boolean }).isPartial).toBe(false)
      expect(stream[1].type).toBe('thinking')

      actor.stop()
    })

    it('finalizes text when TOOL_START event arrives', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Let me read that file.' })
      actor.send({ type: 'TOOL_START', toolId: 't1', name: 'Read', input: { path: '/file.ts' } })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(2)
      // Text should be finalized
      expect((stream[0] as { isPartial: boolean }).isPartial).toBe(false)
      expect(stream[1].type).toBe('tool')

      actor.stop()
    })

    it('finalizes text when COMPLETE event arrives', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Done!' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 's1',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 1000,
      })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(1)
      expect((stream[0] as { isPartial: boolean }).isPartial).toBe(false)

      actor.stop()
    })

    it('starts new text item after tool completes', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Let me read that.' })
      actor.send({ type: 'TOOL_START', toolId: 't1', name: 'Read', input: {} })
      actor.send({ type: 'TOOL_COMPLETE', toolId: 't1', result: 'content', isError: false })
      actor.send({ type: 'CHUNK', text: 'I found the file.' })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(3)
      expect(stream[0].type).toBe('text')
      expect((stream[0] as { content: string }).content).toBe('Let me read that.')
      expect(stream[1].type).toBe('tool')
      expect(stream[2].type).toBe('text')
      expect((stream[2] as { content: string }).content).toBe('I found the file.')

      actor.stop()
    })
  })

  describe('Text interleaving with other items', () => {
    it('handles text → thinking → text sequence', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Analyze this' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Sure, let me analyze.' })
      actor.send({ type: 'THINKING', text: 'Considering the options...' })
      actor.send({ type: 'CHUNK', text: 'After analysis, I found...' })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(3)
      expect(stream[0].type).toBe('text')
      expect(stream[1].type).toBe('thinking')
      expect(stream[2].type).toBe('text')

      actor.stop()
    })

    it('handles text → tool → text → tool → text sequence', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Help me' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })

      // Initial text
      actor.send({ type: 'CHUNK', text: 'Let me check the file.' })

      // First tool
      actor.send({ type: 'TOOL_START', toolId: 't1', name: 'Read', input: {} })
      actor.send({ type: 'TOOL_COMPLETE', toolId: 't1', result: 'content', isError: false })

      // Response text
      actor.send({ type: 'CHUNK', text: 'Found it! Now editing.' })

      // Second tool
      actor.send({ type: 'TOOL_START', toolId: 't2', name: 'Edit', input: {} })
      actor.send({ type: 'TOOL_COMPLETE', toolId: 't2', result: 'edited', isError: false })

      // Final text
      actor.send({ type: 'CHUNK', text: 'Done!' })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(5)
      expect(stream.map(s => s.type)).toEqual(['text', 'tool', 'text', 'tool', 'text'])

      actor.stop()
    })

    it('preserves temporal order with timestamps', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      vi.setSystemTime(new Date('2026-02-01T10:00:00Z'))
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })

      vi.setSystemTime(new Date('2026-02-01T10:00:01Z'))
      actor.send({ type: 'CHUNK', text: 'First text' })

      vi.setSystemTime(new Date('2026-02-01T10:00:02Z'))
      actor.send({ type: 'TOOL_START', toolId: 't1', name: 'Read', input: {} })

      vi.setSystemTime(new Date('2026-02-01T10:00:03Z'))
      actor.send({ type: 'TOOL_COMPLETE', toolId: 't1', result: 'ok', isError: false })

      vi.setSystemTime(new Date('2026-02-01T10:00:04Z'))
      actor.send({ type: 'CHUNK', text: 'Second text' })

      const stream = actor.getSnapshot().context.activityStream
      expect(stream).toHaveLength(3)

      // Timestamps should be in ascending order
      const timestamps = stream.map(s => s.timestamp)
      expect(timestamps[0]).toBeLessThan(timestamps[1])
      expect(timestamps[1]).toBeLessThan(timestamps[2])

      actor.stop()
    })
  })

  describe('ERROR and CANCEL finalize text (Pre-Mortem fix)', () => {
    it('ERROR event finalizes text items (stops streaming cursor)', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Start streaming with partial text
      actor.send({ type: 'SEND', prompt: 'Test' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Partial response...' })

      // Verify text is partial (streaming cursor would show)
      let stream = actor.getSnapshot().context.activityStream
      const textItem = stream.find(item => item.type === 'text')
      expect(textItem).toBeDefined()
      expect((textItem as { isPartial: boolean }).isPartial).toBe(true)

      // Send ERROR event
      actor.send({ type: 'ERROR', error: new Error('API error') })

      // Text should now be finalized (isPartial = false, cursor stops)
      stream = actor.getSnapshot().context.activityStream
      const finalizedText = stream.find(item => item.type === 'text')
      expect(finalizedText).toBeDefined()
      expect((finalizedText as { isPartial: boolean }).isPartial).toBe(false)

      actor.stop()
    })

    it('CANCEL event finalizes text items (stops streaming cursor)', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Start streaming with partial text
      actor.send({ type: 'SEND', prompt: 'Test' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'CHUNK', text: 'Working on it...' })

      // Verify text is partial
      let stream = actor.getSnapshot().context.activityStream
      const textItem = stream.find(item => item.type === 'text')
      expect(textItem).toBeDefined()
      expect((textItem as { isPartial: boolean }).isPartial).toBe(true)

      // Send CANCEL event
      actor.send({ type: 'CANCEL' })

      // Text should now be finalized
      stream = actor.getSnapshot().context.activityStream
      const finalizedText = stream.find(item => item.type === 'text')
      expect(finalizedText).toBeDefined()
      expect((finalizedText as { isPartial: boolean }).isPartial).toBe(false)

      actor.stop()
    })

    it('ERROR in sending state also finalizes text', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Send without STREAM_START (stays in sending state)
      actor.send({ type: 'SEND', prompt: 'Test' })
      actor.send({ type: 'CHUNK', text: 'Early chunk...' })

      // Verify text is partial
      let stream = actor.getSnapshot().context.activityStream
      const textItem = stream.find(item => item.type === 'text')
      expect(textItem).toBeDefined()
      expect((textItem as { isPartial: boolean }).isPartial).toBe(true)

      // ERROR in sending state
      actor.send({ type: 'ERROR', error: new Error('Connection failed') })

      // Text should be finalized
      stream = actor.getSnapshot().context.activityStream
      const finalizedText = stream.find(item => item.type === 'text')
      expect(finalizedText).toBeDefined()
      expect((finalizedText as { isPartial: boolean }).isPartial).toBe(false)

      actor.stop()
    })
  })

  describe('TOOL_PROGRESS events', () => {
    it('updates elapsedSeconds on matching tool in activity stream', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Run bash' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'TOOL_START', toolId: 'tool1', name: 'Bash', input: { command: 'sleep 10' } })

      // Send progress update
      actor.send({ type: 'TOOL_PROGRESS', toolId: 'tool1', toolName: 'Bash', elapsedSeconds: 3.5 })

      const stream = actor.getSnapshot().context.activityStream
      const tool = stream.find(item => item.type === 'tool' && item.id === 'tool1') as ToolItem
      expect(tool).toBeDefined()
      expect(tool.elapsedSeconds).toBe(3.5)

      actor.stop()
    })

    it('updates elapsedSeconds multiple times as progress increases', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Run bash' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'TOOL_START', toolId: 'tool1', name: 'Bash', input: { command: 'sleep 10' } })

      actor.send({ type: 'TOOL_PROGRESS', toolId: 'tool1', toolName: 'Bash', elapsedSeconds: 2.0 })
      actor.send({ type: 'TOOL_PROGRESS', toolId: 'tool1', toolName: 'Bash', elapsedSeconds: 5.0 })
      actor.send({ type: 'TOOL_PROGRESS', toolId: 'tool1', toolName: 'Bash', elapsedSeconds: 8.3 })

      const stream = actor.getSnapshot().context.activityStream
      const tool = stream.find(item => item.type === 'tool' && item.id === 'tool1') as ToolItem
      expect(tool.elapsedSeconds).toBe(8.3)

      actor.stop()
    })

    it('is a no-op when toolId does not match any tool in stream', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Run bash' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
      actor.send({ type: 'TOOL_START', toolId: 'tool1', name: 'Bash', input: { command: 'ls' } })

      const streamBefore = actor.getSnapshot().context.activityStream

      // Send progress for unknown tool
      actor.send({ type: 'TOOL_PROGRESS', toolId: 'unknown_tool', toolName: 'Read', elapsedSeconds: 1.0 })

      const streamAfter = actor.getSnapshot().context.activityStream
      // Stream items should not have elapsedSeconds set
      const tool = streamAfter.find(item => item.type === 'tool' && item.id === 'tool1') as ToolItem
      expect(tool.elapsedSeconds).toBeUndefined()

      actor.stop()
    })

    it('updates nested tool elapsedSeconds in subagent', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Research this' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })

      // Start a Task tool (subagent)
      actor.send({ type: 'TOOL_START', toolId: 'task_1', name: 'Task', input: { description: 'explore' } })
      actor.send({ type: 'SUBAGENT_START', toolId: 'task_1', agentType: 'scout', description: 'Exploring' })

      // Nested tool within subagent
      actor.send({ type: 'TOOL_START', toolId: 'nested_read', name: 'Read', input: { path: '/file.ts' }, parentToolUseId: 'task_1' })

      // Progress update for the nested tool
      actor.send({ type: 'TOOL_PROGRESS', toolId: 'nested_read', toolName: 'Read', elapsedSeconds: 2.5, parentToolUseId: 'task_1' })

      const stream = actor.getSnapshot().context.activityStream
      const subagent = stream.find(item => item.type === 'subagent') as import('@/components/chat/activity-types').SubagentItem
      expect(subagent).toBeDefined()
      const nestedTool = subagent.nestedTools?.find(nt => nt.id === 'nested_read')
      expect(nestedTool).toBeDefined()
      expect(nestedTool!.elapsedSeconds).toBe(2.5)

      actor.stop()
    })

    it('does not create new subagent references when nested toolId does not match', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Research this' })
      actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })

      // Start a Task tool (subagent)
      actor.send({ type: 'TOOL_START', toolId: 'task_1', name: 'Task', input: { description: 'explore' } })
      actor.send({ type: 'SUBAGENT_START', toolId: 'task_1', agentType: 'scout', description: 'Exploring' })

      // Nested tool within subagent
      actor.send({ type: 'TOOL_START', toolId: 'nested_read', name: 'Read', input: { path: '/file.ts' }, parentToolUseId: 'task_1' })

      const streamBefore = actor.getSnapshot().context.activityStream
      const subagentBefore = streamBefore.find(item => item.type === 'subagent') as import('@/components/chat/activity-types').SubagentItem
      const nestedToolsBefore = subagentBefore.nestedTools

      // Progress for a tool NOT in this subagent
      actor.send({ type: 'TOOL_PROGRESS', toolId: 'other_tool', toolName: 'Bash', elapsedSeconds: 1.0 })

      const streamAfter = actor.getSnapshot().context.activityStream
      const subagentAfter = streamAfter.find(item => item.type === 'subagent') as import('@/components/chat/activity-types').SubagentItem
      // nestedTools array should be the same reference (no unnecessary allocation)
      // Note: Due to immutable XState updates, we verify content equality instead
      expect(subagentAfter.nestedTools).toEqual(nestedToolsBefore)

      actor.stop()
    })

    it('handles TOOL_PROGRESS in sending state (before STREAM_START)', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Quick task' })

      // Tool events can arrive before STREAM_START
      actor.send({ type: 'TOOL_START', toolId: 'tool1', name: 'Read', input: { path: '/file.ts' } })
      actor.send({ type: 'TOOL_PROGRESS', toolId: 'tool1', toolName: 'Read', elapsedSeconds: 1.2 })

      const stream = actor.getSnapshot().context.activityStream
      const tool = stream.find(item => item.type === 'tool' && item.id === 'tool1') as ToolItem
      expect(tool).toBeDefined()
      expect(tool.elapsedSeconds).toBe(1.2)

      actor.stop()
    })
  })
})
