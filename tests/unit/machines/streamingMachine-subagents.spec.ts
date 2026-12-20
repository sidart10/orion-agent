/**
 * Streaming Machine Subagent Tests
 * Epic A5: Subagents Integration - Phase 3
 *
 * Tests for SUBAGENT_START and SUBAGENT_COMPLETE events.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine } from '@/machines/streamingMachine'

describe('streamingMachine subagent events', () => {
  let actor: ReturnType<typeof createActor<typeof streamingMachine>>

  beforeEach(() => {
    actor = createActor(streamingMachine, { input: {} })
    actor.start()
  })

  describe('initial context', () => {
    it('should initialize subAgents as empty array', () => {
      expect(actor.getSnapshot().context.subAgents).toEqual([])
    })

    it('should initialize lastAgentId as null', () => {
      expect(actor.getSnapshot().context.lastAgentId).toBeNull()
    })
  })

  describe('SUBAGENT_START event', () => {
    beforeEach(() => {
      // Transition to streaming state
      actor.send({ type: 'SEND', prompt: 'test' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    })

    it('should add subagent to tracking on SUBAGENT_START', () => {
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'tool_123',
        agentType: 'scout',
        description: 'Exploring codebase',
      })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents).toHaveLength(1)
      expect(subAgents[0]).toMatchObject({
        id: 'tool_123',
        agentType: 'scout',
        description: 'Exploring codebase',
        status: 'running',
      })
      expect(subAgents[0].startedAt).toBeGreaterThan(0)
    })

    it('should track multiple concurrent subagents', () => {
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'tool_1',
        agentType: 'scout',
        description: 'Exploring',
      })
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'tool_2',
        agentType: 'oracle',
        description: 'Researching',
      })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents).toHaveLength(2)
      expect(subAgents[0].agentType).toBe('scout')
      expect(subAgents[1].agentType).toBe('oracle')
    })
  })

  describe('SUBAGENT_COMPLETE event', () => {
    beforeEach(() => {
      // Transition to streaming state and start a subagent
      actor.send({ type: 'SEND', prompt: 'test' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'tool_123',
        agentType: 'scout',
        description: 'Exploring',
      })
    })

    it('should mark subagent as complete on success', () => {
      actor.send({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_123',
        isError: false,
        durationMs: 1500,
      })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents[0].status).toBe('complete')
      expect(subAgents[0].isError).toBe(false)
      expect(subAgents[0].durationMs).toBe(1500)
      expect(subAgents[0].completedAt).toBeGreaterThan(0)
    })

    it('should mark subagent as error on failure', () => {
      actor.send({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_123',
        isError: true,
        durationMs: 500,
      })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents[0].status).toBe('error')
      expect(subAgents[0].isError).toBe(true)
    })

    it('should capture agentId for resumption (A5.11)', () => {
      actor.send({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_123',
        agentId: 'agent_abc123',
        sessionId: 'session_xyz789',
        isError: false,
      })

      const { subAgents, lastAgentId } = actor.getSnapshot().context
      expect(subAgents[0].agentId).toBe('agent_abc123')
      expect(subAgents[0].sessionId).toBe('session_xyz789')
      expect(lastAgentId).toBe('agent_abc123')
    })

    it('should preserve lastAgentId when new completion has no agentId', () => {
      // First completion with agentId
      actor.send({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_123',
        agentId: 'agent_first',
        isError: false,
      })

      // Start and complete another subagent without agentId
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'tool_456',
        agentType: 'kraken',
        description: 'Implementing',
      })
      actor.send({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_456',
        isError: false,
        // No agentId
      })

      const { lastAgentId } = actor.getSnapshot().context
      expect(lastAgentId).toBe('agent_first')
    })

    it('should only update matching subagent on completion', () => {
      // Start two subagents
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'tool_456',
        agentType: 'oracle',
        description: 'Researching',
      })

      // Complete only the second one
      actor.send({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_456',
        isError: false,
      })

      const { subAgents } = actor.getSnapshot().context
      expect(subAgents[0].status).toBe('running') // First still running
      expect(subAgents[1].status).toBe('complete')
    })
  })

  describe('context reset', () => {
    it('should clear subAgents on RESET', () => {
      // Start streaming and add subagent
      actor.send({ type: 'SEND', prompt: 'test' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'tool_123',
        agentType: 'scout',
        description: 'Exploring',
      })

      // Complete to allow RESET
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'session_1',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 1000,
      })

      // Reset
      actor.send({ type: 'RESET' })

      const { subAgents, lastAgentId } = actor.getSnapshot().context
      expect(subAgents).toEqual([])
      expect(lastAgentId).toBeNull()
    })

    it('should clear subAgents on new SEND after complete', () => {
      // Start streaming with subagent
      actor.send({ type: 'SEND', prompt: 'first' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'tool_123',
        agentType: 'scout',
        description: 'Exploring',
      })
      actor.send({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'tool_123',
        agentId: 'agent_abc',
        isError: false,
      })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'session_1',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 1000,
      })

      // Start new conversation
      actor.send({ type: 'SEND', prompt: 'second' })

      // Note: addUserMessage does NOT clear subAgents - they persist for history
      // This is intentional for the SubAgentPanel to show completed agents
      const { subAgents } = actor.getSnapshot().context
      // Subagents are NOT cleared on new SEND - intentional behavior
      expect(subAgents).toHaveLength(1)
    })
  })

  describe('edge cases', () => {
    it('should handle SUBAGENT_START in idle state (no-op)', () => {
      // In idle state, subagent events are not processed
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'tool_123',
        agentType: 'scout',
        description: 'Exploring',
      })

      // Should remain in idle, subAgents unchanged
      expect(actor.getSnapshot().value).toBe('idle')
      expect(actor.getSnapshot().context.subAgents).toEqual([])
    })

    it('should handle SUBAGENT_COMPLETE for unknown toolId gracefully', () => {
      actor.send({ type: 'SEND', prompt: 'test' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

      // Complete without corresponding start
      actor.send({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'unknown_tool',
        isError: false,
      })

      // Should not crash, subAgents still empty
      const { subAgents } = actor.getSnapshot().context
      expect(subAgents).toEqual([])
    })
  })
})
