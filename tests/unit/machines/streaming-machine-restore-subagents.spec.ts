/**
 * Streaming Machine - Reconstruct subAgents from activityStream on LOAD_MESSAGES
 *
 * After cold restore (loading from DB), context.subAgents is empty because it's
 * never persisted. However, subagent data IS preserved in activityStream as
 * SubagentItem entries. This test verifies that loadMessagesWithCleanup
 * reconstructs SubAgentInfo[] from those SubagentItem entries.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine } from '@/machines/streamingMachine'
import type { ChatMessage } from '@/machines/streaming/types'
import type { SubagentItem, ActivityItem, ToolItem, TextItem, ThinkingItem } from '@/components/chat/activity-types'

// =============================================================================
// Test Data Factories
// =============================================================================

function createSubagentItem(overrides: Partial<SubagentItem> = {}): SubagentItem {
  return {
    type: 'subagent',
    id: `subagent_tool_${Date.now()}`,
    agentType: 'scout',
    description: 'Exploring codebase',
    status: 'complete',
    timestamp: Date.now(),
    startedAt: Date.now() - 5000,
    completedAt: Date.now(),
    durationMs: 5000,
    ...overrides,
  }
}

function createToolItem(overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    type: 'tool',
    id: `tool_${Date.now()}`,
    name: 'Read',
    args: '{"path":"/file.ts"}',
    status: 'complete',
    timestamp: Date.now(),
    ...overrides,
  }
}

function createTextItem(overrides: Partial<TextItem> = {}): TextItem {
  return {
    type: 'text',
    id: `text_${Date.now()}`,
    content: 'Some response text',
    timestamp: Date.now(),
    ...overrides,
  }
}

function createThinkingItem(overrides: Partial<ThinkingItem> = {}): ThinkingItem {
  return {
    type: 'thinking',
    id: `think_${Date.now()}`,
    content: 'Let me think about this...',
    timestamp: Date.now(),
    ...overrides,
  }
}

function createAssistantMessageWithSubagents(
  subagentItems: SubagentItem[],
  otherItems: ActivityItem[] = [],
): ChatMessage {
  return {
    id: `msg_${Date.now()}`,
    role: 'assistant',
    content: 'Here is the result.',
    timestamp: Date.now(),
    activityStream: [...otherItems, ...subagentItems],
  }
}

// =============================================================================
// Tests
// =============================================================================

describe('loadMessagesWithCleanup - subAgents reconstruction', () => {
  let actor: ReturnType<typeof createActor<typeof streamingMachine>>

  beforeEach(() => {
    actor = createActor(streamingMachine, { input: {} })
    actor.start()
  })

  describe('basic reconstruction', () => {
    it('should reconstruct a single completed subagent from activityStream', () => {
      const subagentItem = createSubagentItem({
        id: 'subagent_tool_abc',
        agentType: 'scout',
        description: 'Exploring codebase',
        status: 'complete',
        startedAt: 1000,
        completedAt: 6000,
        durationMs: 5000,
        isError: false,
      })

      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'help me', timestamp: 100 },
        createAssistantMessageWithSubagents([subagentItem]),
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents).toHaveLength(1)
      expect(subAgents[0]).toMatchObject({
        id: 'tool_abc', // stripped 'subagent_' prefix
        agentType: 'scout',
        description: 'Exploring codebase',
        status: 'complete',
        startedAt: 1000,
        completedAt: 6000,
        durationMs: 5000,
        isError: false,
      })
    })

    it('should reconstruct multiple subagents preserving order', () => {
      const sub1 = createSubagentItem({
        id: 'subagent_tool_1',
        agentType: 'scout',
        description: 'Exploring',
        status: 'complete',
        startedAt: 1000,
        completedAt: 3000,
        durationMs: 2000,
      })
      const sub2 = createSubagentItem({
        id: 'subagent_tool_2',
        agentType: 'oracle',
        description: 'Researching',
        status: 'complete',
        startedAt: 1500,
        completedAt: 5000,
        durationMs: 3500,
      })
      const sub3 = createSubagentItem({
        id: 'subagent_tool_3',
        agentType: 'kraken',
        description: 'Implementing',
        status: 'error',
        isError: true,
        startedAt: 4000,
        completedAt: 7000,
        durationMs: 3000,
      })

      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'test', timestamp: 100 },
        createAssistantMessageWithSubagents([sub1, sub2, sub3]),
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents).toHaveLength(3)
      expect(subAgents[0].id).toBe('tool_1')
      expect(subAgents[0].agentType).toBe('scout')
      expect(subAgents[1].id).toBe('tool_2')
      expect(subAgents[1].agentType).toBe('oracle')
      expect(subAgents[2].id).toBe('tool_3')
      expect(subAgents[2].agentType).toBe('kraken')
      expect(subAgents[2].isError).toBe(true)
    })

    it('should reconstruct an errored subagent with isError=true', () => {
      const sub = createSubagentItem({
        id: 'subagent_tool_err',
        agentType: 'oracle',
        description: 'Research failed',
        status: 'error',
        isError: true,
        startedAt: 1000,
        completedAt: 2000,
        durationMs: 1000,
      })

      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'test', timestamp: 100 },
        createAssistantMessageWithSubagents([sub]),
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents[0].status).toBe('error')
      expect(subAgents[0].isError).toBe(true)
    })
  })

  describe('id prefix stripping', () => {
    it('should strip "subagent_" prefix from SubagentItem ids', () => {
      const sub = createSubagentItem({ id: 'subagent_toolu_01JN' })
      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'test', timestamp: 100 },
        createAssistantMessageWithSubagents([sub]),
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents[0].id).toBe('toolu_01JN')
    })

    it('should keep full id if no "subagent_" prefix present', () => {
      // Edge case: if somehow the id doesn't have the prefix
      const sub = createSubagentItem({ id: 'raw_tool_id' })
      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'test', timestamp: 100 },
        createAssistantMessageWithSubagents([sub]),
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents[0].id).toBe('raw_tool_id')
    })
  })

  describe('mixed activityStream items', () => {
    it('should only reconstruct subagent items, ignoring tools and text', () => {
      const tool = createToolItem({ id: 'tool_read_1' })
      const text = createTextItem({ id: 'text_1' })
      const thinking = createThinkingItem({ id: 'think_1' })
      const sub = createSubagentItem({
        id: 'subagent_tool_mix',
        agentType: 'scout',
        description: 'Mixed stream',
        status: 'complete',
      })

      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'test', timestamp: 100 },
        {
          id: 'asst_1',
          role: 'assistant',
          content: 'Result',
          timestamp: 200,
          activityStream: [thinking, tool, sub, text],
        },
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents).toHaveLength(1)
      expect(subAgents[0].agentType).toBe('scout')
    })
  })

  describe('edge cases', () => {
    it('should return empty subAgents when activityStream has no subagent items', () => {
      const tool = createToolItem({ id: 'tool_1' })
      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'test', timestamp: 100 },
        {
          id: 'asst_1',
          role: 'assistant',
          content: 'Result',
          timestamp: 200,
          activityStream: [tool],
        },
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents).toEqual([])
    })

    it('should return empty subAgents when no assistant message has activityStream', () => {
      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'test', timestamp: 100 },
        { id: 'asst_1', role: 'assistant', content: 'Hello', timestamp: 200 },
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents).toEqual([])
    })

    it('should return empty subAgents when messages array is empty', () => {
      actor.send({ type: 'LOAD_MESSAGES', messages: [] })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents).toEqual([])
    })

    it('should use the LAST assistant message activityStream (matching activityStream restore behavior)', () => {
      const sub1 = createSubagentItem({
        id: 'subagent_tool_old',
        agentType: 'scout',
        description: 'Old agent',
        status: 'complete',
      })
      const sub2 = createSubagentItem({
        id: 'subagent_tool_new',
        agentType: 'oracle',
        description: 'New agent',
        status: 'complete',
      })

      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'first', timestamp: 100 },
        createAssistantMessageWithSubagents([sub1]),
        { id: 'user_2', role: 'user', content: 'second', timestamp: 300 },
        createAssistantMessageWithSubagents([sub2]),
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const { subAgents } = actor.getSnapshot().context
      // Should only reconstruct from the LAST assistant message (same as activityStream restore)
      expect(subAgents).toHaveLength(1)
      expect(subAgents[0].agentType).toBe('oracle')
    })
  })

  describe('interaction with existing LOAD_MESSAGES behavior', () => {
    it('should still restore activityStream correctly alongside subAgents', () => {
      const sub = createSubagentItem({
        id: 'subagent_tool_both',
        agentType: 'scout',
        description: 'Both test',
        status: 'complete',
      })
      const tool = createToolItem({ id: 'tool_both' })

      const messages: ChatMessage[] = [
        { id: 'user_1', role: 'user', content: 'test', timestamp: 100 },
        {
          id: 'asst_1',
          role: 'assistant',
          content: 'Result',
          timestamp: 200,
          activityStream: [tool, sub],
        },
      ]

      actor.send({ type: 'LOAD_MESSAGES', messages })

      const ctx = actor.getSnapshot().context
      // activityStream should be restored (existing behavior)
      expect(ctx.activityStream).toHaveLength(2)
      // subAgents should also be reconstructed (new behavior)
      expect(ctx.subAgents).toHaveLength(1)
      expect(ctx.subAgents[0].agentType).toBe('scout')
    })

    it('should clear transient state while restoring subAgents', () => {
      // First, put the machine in a state with some transient data
      actor.send({ type: 'SEND', prompt: 'test' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'live_tool',
        agentType: 'scout',
        description: 'Live agent',
      })

      // Verify live subagent exists
      expect(actor.getSnapshot().context.subAgents).toHaveLength(1)

      // Now do a LOAD_MESSAGES with a different subagent in activityStream
      const sub = createSubagentItem({
        id: 'subagent_tool_loaded',
        agentType: 'oracle',
        description: 'Loaded agent',
        status: 'complete',
      })

      // Need to complete before LOAD_MESSAGES (machine must accept it from idle/complete/error)
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'sess_1',
        costUsd: 0,
        tokenCount: 0,
        inputTokens: 0,
        durationMs: 0,
      })

      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          { id: 'user_1', role: 'user', content: 'test', timestamp: 100 },
          createAssistantMessageWithSubagents([sub]),
        ],
      })

      const { subAgents } = actor.getSnapshot().context
      // Should have ONLY the loaded subagent, not the live one
      expect(subAgents).toHaveLength(1)
      expect(subAgents[0].agentType).toBe('oracle')
    })
  })
})
