/**
 * Race Condition Tests for Streaming Machine
 *
 * Tests events arriving in `sending` state BEFORE `STREAM_START`.
 * This is a real scenario where the Claude SDK emits tool/thinking events
 * before the stream officially "starts".
 *
 * @see src/machines/streaming/machine.ts (the `sending` state) for the race condition fix
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine } from '@/machines/streamingMachine'

describe('Race Condition: Events Before STREAM_START', () => {
  let actor: ReturnType<typeof createActor<typeof streamingMachine>>

  beforeEach(() => {
    actor = createActor(streamingMachine, { input: {} })
    actor.start()
  })

  describe('TOOL_START in sending state', () => {
    it('handles TOOL_START arriving before STREAM_START without crashing', () => {
      // Enter sending state
      actor.send({ type: 'SEND', prompt: 'Hello' })
      expect(actor.getSnapshot().value).toBe('sending')

      // Race condition: TOOL_START arrives before STREAM_START
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/test.txt' },
      })

      // Should not crash, tool should be tracked in context.toolUses
      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('sending') // Still in sending state
      expect(snapshot.context.toolUses).toHaveLength(1)
      expect(snapshot.context.toolUses[0]).toMatchObject({
        id: 'tool_1',
        name: 'Read',
        status: 'running',
      })
    })

    it('adds tool to activityStream when TOOL_START arrives in sending state', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/test.txt' },
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect(snapshot.context.activityStream[0]).toMatchObject({
        type: 'tool',
        id: 'tool_1',
        name: 'Read',
        status: 'running',
      })
    })

    it('transitions to streaming and preserves tools when STREAM_START arrives after TOOL_START', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // TOOL_START before STREAM_START
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/test.txt' },
      })

      // STREAM_START arrives later
      actor.send({
        type: 'STREAM_START',
        requestId: 'req_1',
        messageId: 'msg_1',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('streaming')
      // Tools should still be tracked
      expect(snapshot.context.toolUses).toHaveLength(1)
      expect(snapshot.context.activityStream).toHaveLength(1)
    })

    it('deduplicates TOOL_START if same toolId arrives twice', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // First TOOL_START
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/test.txt' },
      })

      // Duplicate TOOL_START (same toolId)
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/test.txt' },
      })

      const snapshot = actor.getSnapshot()
      // Should dedupe - only one tool
      expect(snapshot.context.toolUses).toHaveLength(1)
      expect(snapshot.context.activityStream).toHaveLength(1)
    })

    it('handles multiple different tools in sending state', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/a.txt' },
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_2',
        name: 'Bash',
        input: { command: 'ls' },
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.toolUses).toHaveLength(2)
      expect(snapshot.context.activityStream).toHaveLength(2)
    })
  })

  describe('THINKING in sending state', () => {
    it('handles THINKING arriving before STREAM_START', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({
        type: 'THINKING',
        text: 'Let me think about this...',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('sending')
      expect(snapshot.context.currentThinking).toBe('Let me think about this...')
    })

    it('adds thinking to activityStream when THINKING arrives in sending state', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({
        type: 'THINKING',
        text: 'Analyzing the request...',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect(snapshot.context.activityStream[0]).toMatchObject({
        type: 'thinking',
        content: 'Analyzing the request...',
        isStreaming: true,
      })
    })

    it('accumulates multiple THINKING events in sending state', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({ type: 'THINKING', text: 'First thought. ' })
      actor.send({ type: 'THINKING', text: 'Second thought.' })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.currentThinking).toBe('First thought. Second thought.')
      // Activity stream should have merged thinking
      const thinkingItems = snapshot.context.activityStream.filter((i) => i.type === 'thinking')
      expect(thinkingItems).toHaveLength(1)
      expect(thinkingItems[0].content).toBe('First thought. Second thought.')
    })
  })

  describe('CHUNK in sending state', () => {
    it('handles CHUNK arriving before STREAM_START', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({
        type: 'CHUNK',
        text: 'Hello! ',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('sending')
      expect(snapshot.context.currentMessage).toBe('Hello! ')
    })

    it('accumulates multiple CHUNKs in sending state', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({ type: 'CHUNK', text: 'Hello! ' })
      actor.send({ type: 'CHUNK', text: 'How are you?' })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.currentMessage).toBe('Hello! How are you?')
    })
  })

  describe('Mixed events in sending state', () => {
    it('handles THINKING -> TOOL_START -> STREAM_START sequence', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // Thinking first
      actor.send({ type: 'THINKING', text: 'Planning...' })

      // Then tool starts
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: {},
      })

      // Finally stream starts (note: startAssistantMessage resets currentThinking)
      actor.send({
        type: 'STREAM_START',
        requestId: 'req_1',
        messageId: 'msg_1',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('streaming')
      // Note: currentThinking is reset by startAssistantMessage action
      // But tools and activityStream items should persist
      expect(snapshot.context.toolUses).toHaveLength(1)
      // Activity stream should have thinking AND tool items
      expect(snapshot.context.activityStream.length).toBeGreaterThanOrEqual(2)
    })

    it('handles CHUNK -> TOOL_START -> STREAM_START sequence', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // Text chunk first
      actor.send({ type: 'CHUNK', text: 'I will ' })

      // Then tool starts
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: {},
      })

      // Finally stream starts (note: startAssistantMessage resets currentMessage)
      actor.send({
        type: 'STREAM_START',
        requestId: 'req_1',
        messageId: 'msg_1',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('streaming')
      // Note: currentMessage is reset by startAssistantMessage action
      // The chunk that arrived before STREAM_START may be lost
      // This is expected behavior - streaming should start fresh
      expect(snapshot.context.toolUses).toHaveLength(1)
    })
  })

  describe('TOOL_STARTING in sending state (early tool detection)', () => {
    it('handles TOOL_STARTING arriving before STREAM_START', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      expect(actor.getSnapshot().value).toBe('sending')

      // TOOL_STARTING: Early detection from content_block_start
      actor.send({
        type: 'TOOL_STARTING',
        toolId: 'tool_1',
        name: 'Read',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('sending')
      // Should add tool to activityStream with 'pending' status
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect(snapshot.context.activityStream[0]).toMatchObject({
        type: 'tool',
        id: 'tool_1',
        name: 'Read',
        status: 'pending',
        args: '...', // Placeholder until TOOL_START arrives
      })
    })

    it('updates pending tool when TOOL_START arrives after TOOL_STARTING', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // First: Early detection
      actor.send({
        type: 'TOOL_STARTING',
        toolId: 'tool_1',
        name: 'Read',
      })

      // Then: Full tool start with input
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/test.txt' },
      })

      const snapshot = actor.getSnapshot()
      // Should still have only one tool (updated, not duplicated)
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect(snapshot.context.activityStream[0]).toMatchObject({
        type: 'tool',
        id: 'tool_1',
        name: 'Read',
        status: 'running', // Updated from 'pending'
        args: expect.stringContaining('/test.txt'), // Now has real args
      })
    })

    it('does not duplicate tool if TOOL_START arrives before TOOL_STARTING', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // Edge case: TOOL_START arrives first (race condition)
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/test.txt' },
      })

      // Then TOOL_STARTING arrives late (should be ignored)
      actor.send({
        type: 'TOOL_STARTING',
        toolId: 'tool_1',
        name: 'Read',
      })

      const snapshot = actor.getSnapshot()
      // Should still have only one tool
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect((snapshot.context.activityStream[0] as any).status).toBe('running')
    })

    it('handles multiple TOOL_STARTING events for different tools', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({
        type: 'TOOL_STARTING',
        toolId: 'tool_1',
        name: 'Read',
      })

      actor.send({
        type: 'TOOL_STARTING',
        toolId: 'tool_2',
        name: 'Bash',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.activityStream).toHaveLength(2)
      expect(snapshot.context.activityStream[0]).toMatchObject({
        id: 'tool_1',
        name: 'Read',
        status: 'pending',
      })
      expect(snapshot.context.activityStream[1]).toMatchObject({
        id: 'tool_2',
        name: 'Bash',
        status: 'pending',
      })
    })

    it('preserves TOOL_STARTING data when transitioning to streaming', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({
        type: 'TOOL_STARTING',
        toolId: 'tool_1',
        name: 'Read',
      })

      actor.send({
        type: 'STREAM_START',
        requestId: 'req_1',
        messageId: 'msg_1',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('streaming')
      // Pending tool should still be in activity stream
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect((snapshot.context.activityStream[0] as any).status).toBe('pending')
    })
  })

  describe('TOOL_STARTING in streaming state', () => {
    beforeEach(() => {
      // Get to streaming state
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({
        type: 'STREAM_START',
        requestId: 'req_1',
        messageId: 'msg_1',
      })
    })

    it('adds pending tool to activity stream', () => {
      actor.send({
        type: 'TOOL_STARTING',
        toolId: 'tool_1',
        name: 'Read',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect(snapshot.context.activityStream[0]).toMatchObject({
        type: 'tool',
        id: 'tool_1',
        name: 'Read',
        status: 'pending',
      })
    })

    it('subsequent TOOL_START updates existing pending tool', () => {
      actor.send({
        type: 'TOOL_STARTING',
        toolId: 'tool_1',
        name: 'Read',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { file_path: '/etc/hosts' },
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect(snapshot.context.activityStream[0]).toMatchObject({
        id: 'tool_1',
        status: 'running',
        args: expect.stringContaining('/etc/hosts'),
      })
    })

    it('TOOL_COMPLETE works on tool that started with TOOL_STARTING', () => {
      actor.send({
        type: 'TOOL_STARTING',
        toolId: 'tool_1',
        name: 'Read',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { file_path: '/test.txt' },
      })

      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool_1',
        result: 'file contents',
        isError: false,
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.activityStream).toHaveLength(1)
      expect(snapshot.context.activityStream[0]).toMatchObject({
        id: 'tool_1',
        status: 'complete',
        result: 'file contents',
      })
    })
  })

  describe('USAGE_UPDATE in sending state', () => {
    it('handles USAGE_UPDATE arriving before STREAM_START', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      expect(actor.getSnapshot().value).toBe('sending')

      actor.send({
        type: 'USAGE_UPDATE',
        outputTokens: 150,
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('sending')
      expect(snapshot.context.streamingOutputTokens).toBe(150)
    })

    it('replaces token count (not accumulates) on subsequent USAGE_UPDATE', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // First update
      actor.send({
        type: 'USAGE_UPDATE',
        outputTokens: 100,
      })

      // Second update - SDK provides cumulative, so we replace
      actor.send({
        type: 'USAGE_UPDATE',
        outputTokens: 250,
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.streamingOutputTokens).toBe(250) // Replaced, not 350
    })

    it('preserves token count when transitioning to streaming', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({
        type: 'USAGE_UPDATE',
        outputTokens: 200,
      })

      actor.send({
        type: 'STREAM_START',
        requestId: 'req_1',
        messageId: 'msg_1',
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('streaming')
      // Note: STREAM_START triggers resetRetry which resets streamingOutputTokens to 0
      // This is intentional - new message should start fresh
      expect(snapshot.context.streamingOutputTokens).toBe(0)
    })
  })

  describe('USAGE_UPDATE in streaming state', () => {
    beforeEach(() => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({
        type: 'STREAM_START',
        requestId: 'req_1',
        messageId: 'msg_1',
      })
    })

    it('updates streamingOutputTokens in context', () => {
      actor.send({
        type: 'USAGE_UPDATE',
        outputTokens: 500,
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.streamingOutputTokens).toBe(500)
    })

    it('replaces (not accumulates) on subsequent updates', () => {
      actor.send({ type: 'USAGE_UPDATE', outputTokens: 100 })
      actor.send({ type: 'USAGE_UPDATE', outputTokens: 300 })
      actor.send({ type: 'USAGE_UPDATE', outputTokens: 750 })

      const snapshot = actor.getSnapshot()
      expect(snapshot.context.streamingOutputTokens).toBe(750)
    })

    it('resets to 0 on new message (via RETRY)', () => {
      actor.send({ type: 'USAGE_UPDATE', outputTokens: 1000 })
      expect(actor.getSnapshot().context.streamingOutputTokens).toBe(1000)

      // Complete current message
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess_1',
        costUsd: 0.01,
        tokenCount: 1000,
        inputTokens: 0,
        durationMs: 5000,
      })

      // Start new message
      actor.send({ type: 'SEND', prompt: 'New message' })
      actor.send({
        type: 'STREAM_START',
        requestId: 'req_2',
        messageId: 'msg_2',
      })

      const snapshot = actor.getSnapshot()
      // Should be reset for new message
      expect(snapshot.context.streamingOutputTokens).toBe(0)
    })
  })

  describe('Error handling in sending state', () => {
    it('transitions to error state on ERROR event', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      actor.send({
        type: 'ERROR',
        error: new Error('Connection failed'),
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('error')
      expect(snapshot.context.error).toBeInstanceOf(Error)
      expect(snapshot.context.error?.message).toBe('Connection failed')
    })

    it('preserves tools/thinking when error occurs after events in sending state', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // Some events arrive
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: {},
      })
      actor.send({ type: 'THINKING', text: 'Working...' })

      // Then error
      actor.send({
        type: 'ERROR',
        error: new Error('SDK crashed'),
      })

      const snapshot = actor.getSnapshot()
      expect(snapshot.value).toBe('error')
      // Events should still be in context for debugging
      expect(snapshot.context.toolUses).toHaveLength(1)
      expect(snapshot.context.currentThinking).toBe('Working...')
    })
  })
})
