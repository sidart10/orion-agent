/**
 * Streaming Machine - Subagent Hierarchy Tests
 * Epic: Nested Sub-Agent Hierarchy in ActivityStream
 *
 * Tests for parentToolUseId propagation through the streaming machine:
 * - pushToolToStream sets parentSubagentId on child ToolItems
 * - pushToolToStream populates nestedTools[] on parent SubagentItem
 * - updateToolInStream updates nested tool status on completion
 * - Backward compatibility: tools without parentToolUseId remain flat
 * - Parallel subagents: tools route to correct parent
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine } from '@/machines/streamingMachine'
import type {
  ToolItem,
  SubagentItem,
  NestedToolInfo,
} from '@/components/chat/activity-types'

// =============================================================================
// Helpers
// =============================================================================

/** Create an actor already in the streaming state (after SEND + STREAM_START) */
function createStreamingActor() {
  const actor = createActor(streamingMachine, { input: {} })
  actor.start()
  actor.send({ type: 'SEND', prompt: 'Test' })
  actor.send({ type: 'STREAM_START', requestId: 'req1', messageId: 'msg1' })
  return actor
}

/** Get the activity stream from actor snapshot */
function getStream(actor: ReturnType<typeof createActor>) {
  return actor.getSnapshot().context.activityStream
}

/** Find the first subagent item in the stream */
function findSubagent(actor: ReturnType<typeof createActor>, toolId: string): SubagentItem | undefined {
  return getStream(actor).find(
    (item: any) => item.type === 'subagent' && item.id === `subagent_${toolId}`
  ) as SubagentItem | undefined
}

/** Find a tool item in the stream by toolId */
function findTool(actor: ReturnType<typeof createActor>, toolId: string): ToolItem | undefined {
  return getStream(actor).find(
    (item: any) => item.type === 'tool' && item.id === toolId
  ) as ToolItem | undefined
}

// =============================================================================
// Tests
// =============================================================================

describe('streamingMachine subagent hierarchy', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // ---------------------------------------------------------------------------
  // pushToolToStream with parentToolUseId
  // ---------------------------------------------------------------------------

  describe('pushToolToStream with parentToolUseId', () => {
    it('tags tool with parentSubagentId when parentToolUseId is present', () => {
      const actor = createStreamingActor()

      // 1. Start a subagent
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Researching topic',
      })

      // 2. Start a child tool with parentToolUseId
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Read',
        input: { path: '/docs.md' },
        parentToolUseId: 'task_1',
      })

      // 3. Assert: tool has parentSubagentId
      const tool = findTool(actor, 'tool_a')
      expect(tool).toBeDefined()
      expect(tool!.parentSubagentId).toBe('subagent_task_1')

      actor.stop()
    })

    it('adds nested tool to parent subagent nestedTools array', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Researching topic',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Read',
        input: { path: '/docs.md' },
        parentToolUseId: 'task_1',
      })

      const subagent = findSubagent(actor, 'task_1')
      expect(subagent).toBeDefined()
      expect(subagent!.nestedTools).toBeDefined()
      expect(subagent!.nestedTools).toHaveLength(1)

      const nested = subagent!.nestedTools![0]
      expect(nested.id).toBe('tool_a')
      expect(nested.name).toBe('Read')
      expect(nested.status).toBe('running')

      actor.stop()
    })

    it('does not set parentSubagentId when parentToolUseId is absent', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_x',
        name: 'Read',
        input: { path: '/file.ts' },
      })

      const tool = findTool(actor, 'tool_x')
      expect(tool).toBeDefined()
      expect(tool!.parentSubagentId).toBeUndefined()

      actor.stop()
    })

    it('does not set parentSubagentId when parentToolUseId is null', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_x',
        name: 'Read',
        input: { path: '/file.ts' },
        parentToolUseId: null,
      })

      const tool = findTool(actor, 'tool_x')
      expect(tool).toBeDefined()
      expect(tool!.parentSubagentId).toBeUndefined()

      actor.stop()
    })

    it('handles multiple child tools under same subagent', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'scout',
        description: 'Exploring codebase',
      })

      // Three child tools under same parent
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Glob',
        input: { pattern: '**/*.ts' },
        parentToolUseId: 'task_1',
      })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_b',
        name: 'Read',
        input: { path: '/src/index.ts' },
        parentToolUseId: 'task_1',
      })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_c',
        name: 'Read',
        input: { path: '/src/main.ts' },
        parentToolUseId: 'task_1',
      })

      const subagent = findSubagent(actor, 'task_1')
      expect(subagent).toBeDefined()
      expect(subagent!.nestedTools).toHaveLength(3)

      // All should be running
      const statuses = subagent!.nestedTools!.map((nt) => nt.status)
      expect(statuses).toEqual(['running', 'running', 'running'])

      // Verify the IDs match
      const ids = subagent!.nestedTools!.map((nt) => nt.id)
      expect(ids).toEqual(['tool_a', 'tool_b', 'tool_c'])

      // All flat tools should reference the parent
      expect(findTool(actor, 'tool_a')!.parentSubagentId).toBe('subagent_task_1')
      expect(findTool(actor, 'tool_b')!.parentSubagentId).toBe('subagent_task_1')
      expect(findTool(actor, 'tool_c')!.parentSubagentId).toBe('subagent_task_1')

      actor.stop()
    })

    it('nested tool includes args from input', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Research',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Read',
        input: { path: '/docs/readme.md' },
        parentToolUseId: 'task_1',
      })

      const subagent = findSubagent(actor, 'task_1')
      const nested = subagent!.nestedTools![0]
      // args should be a stringified version of the input
      expect(nested.args).toBeDefined()
      expect(typeof nested.args).toBe('string')

      actor.stop()
    })
  })

  // ---------------------------------------------------------------------------
  // updateToolInStream with parentToolUseId
  // ---------------------------------------------------------------------------

  describe('updateToolInStream with parentToolUseId', () => {
    it('updates nested tool status to complete', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Researching',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Read',
        input: { path: '/docs.md' },
        parentToolUseId: 'task_1',
      })

      // Complete the child tool
      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool_a',
        result: 'file content here',
        isError: false,
        parentToolUseId: 'task_1',
      })

      const subagent = findSubagent(actor, 'task_1')
      expect(subagent!.nestedTools).toHaveLength(1)

      const nested = subagent!.nestedTools![0]
      expect(nested.status).toBe('complete')
      expect(nested.isError).toBe(false)
      expect(nested.completedAt).toBeDefined()
      expect(typeof nested.completedAt).toBe('number')

      actor.stop()
    })

    it('updates nested tool status to error', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Researching',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Read',
        input: { path: '/nonexistent.md' },
        parentToolUseId: 'task_1',
      })

      // Complete with error
      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool_a',
        result: 'File not found',
        isError: true,
        parentToolUseId: 'task_1',
      })

      const subagent = findSubagent(actor, 'task_1')
      const nested = subagent!.nestedTools![0]
      expect(nested.status).toBe('error')
      expect(nested.isError).toBe(true)

      actor.stop()
    })

    it('updates both flat tool and nested entry on completion', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Researching',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Read',
        input: { path: '/docs.md' },
        parentToolUseId: 'task_1',
      })

      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool_a',
        result: 'content',
        isError: false,
        parentToolUseId: 'task_1',
      })

      // Check flat ToolItem
      const flatTool = findTool(actor, 'tool_a')
      expect(flatTool!.status).toBe('complete')
      expect(flatTool!.result).toBe('content')
      expect(flatTool!.isError).toBe(false)
      expect(flatTool!.completedAt).toBeDefined()

      // Check nested entry in subagent
      const subagent = findSubagent(actor, 'task_1')
      const nested = subagent!.nestedTools![0]
      expect(nested.status).toBe('complete')
      expect(nested.isError).toBe(false)
      expect(nested.completedAt).toBeDefined()

      actor.stop()
    })

    it('updates correct nested tool when multiple exist', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'scout',
        description: 'Exploring',
      })

      // Start two child tools
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Glob',
        input: { pattern: '*.ts' },
        parentToolUseId: 'task_1',
      })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_b',
        name: 'Read',
        input: { path: '/src/index.ts' },
        parentToolUseId: 'task_1',
      })

      // Complete only tool_a
      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool_a',
        result: ['file1.ts', 'file2.ts'],
        isError: false,
        parentToolUseId: 'task_1',
      })

      const subagent = findSubagent(actor, 'task_1')
      expect(subagent!.nestedTools).toHaveLength(2)

      const nestedA = subagent!.nestedTools!.find((nt) => nt.id === 'tool_a')
      const nestedB = subagent!.nestedTools!.find((nt) => nt.id === 'tool_b')

      expect(nestedA!.status).toBe('complete')
      expect(nestedB!.status).toBe('running')

      actor.stop()
    })
  })

  // ---------------------------------------------------------------------------
  // Backward compatibility
  // ---------------------------------------------------------------------------

  describe('backward compatibility', () => {
    it('tools without parentToolUseId render as flat items (no parentSubagentId)', () => {
      const actor = createStreamingActor()

      // Standard tool flow without any subagent or parentToolUseId
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_flat',
        name: 'Read',
        input: { path: '/file.ts' },
      })

      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool_flat',
        result: 'file content',
        isError: false,
      })

      const tool = findTool(actor, 'tool_flat')
      expect(tool).toBeDefined()
      expect(tool!.parentSubagentId).toBeUndefined()
      expect(tool!.status).toBe('complete')
      expect(tool!.result).toBe('file content')

      // No subagent items should exist
      const subagents = getStream(actor).filter((item: any) => item.type === 'subagent')
      expect(subagents).toHaveLength(0)

      actor.stop()
    })

    it('flat tools do not modify any subagent nestedTools', () => {
      const actor = createStreamingActor()

      // Create a subagent
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Researching',
      })

      // Flat tool (not a child of task_1)
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_flat',
        name: 'Bash',
        input: { command: 'ls' },
      })

      // The subagent should have no nested tools
      const subagent = findSubagent(actor, 'task_1')
      expect(subagent).toBeDefined()
      expect(subagent!.nestedTools).toBeUndefined()

      // The flat tool should not reference the subagent
      const tool = findTool(actor, 'tool_flat')
      expect(tool!.parentSubagentId).toBeUndefined()

      actor.stop()
    })
  })

  // ---------------------------------------------------------------------------
  // Parallel subagents
  // ---------------------------------------------------------------------------

  describe('parallel subagents', () => {
    it('assigns tools to correct parent when multiple subagents active', () => {
      const actor = createStreamingActor()

      // Start two subagents
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Researching APIs',
      })
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_2',
        agentType: 'scout',
        description: 'Exploring codebase',
      })

      // Child tools for each subagent
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_x',
        name: 'Read',
        input: { path: '/api-docs.md' },
        parentToolUseId: 'task_1',
      })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_y',
        name: 'Glob',
        input: { pattern: '**/*.ts' },
        parentToolUseId: 'task_2',
      })

      // Assert oracle subagent has tool_x nested
      const oracle = findSubagent(actor, 'task_1')
      expect(oracle).toBeDefined()
      expect(oracle!.nestedTools).toHaveLength(1)
      expect(oracle!.nestedTools![0].id).toBe('tool_x')
      expect(oracle!.nestedTools![0].name).toBe('Read')

      // Assert scout subagent has tool_y nested
      const scout = findSubagent(actor, 'task_2')
      expect(scout).toBeDefined()
      expect(scout!.nestedTools).toHaveLength(1)
      expect(scout!.nestedTools![0].id).toBe('tool_y')
      expect(scout!.nestedTools![0].name).toBe('Glob')

      // Assert flat tools reference correct parents
      const toolX = findTool(actor, 'tool_x')
      expect(toolX!.parentSubagentId).toBe('subagent_task_1')

      const toolY = findTool(actor, 'tool_y')
      expect(toolY!.parentSubagentId).toBe('subagent_task_2')

      actor.stop()
    })

    it('completing tools in one subagent does not affect the other', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Research',
      })
      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_2',
        agentType: 'scout',
        description: 'Explore',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_x',
        name: 'Read',
        input: { path: '/a.md' },
        parentToolUseId: 'task_1',
      })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_y',
        name: 'Read',
        input: { path: '/b.md' },
        parentToolUseId: 'task_2',
      })

      // Complete tool_x under task_1
      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool_x',
        result: 'content a',
        isError: false,
        parentToolUseId: 'task_1',
      })

      // task_1's nested tool should be complete
      const oracle = findSubagent(actor, 'task_1')
      expect(oracle!.nestedTools![0].status).toBe('complete')

      // task_2's nested tool should still be running
      const scout = findSubagent(actor, 'task_2')
      expect(scout!.nestedTools![0].status).toBe('running')

      actor.stop()
    })
  })

  // ---------------------------------------------------------------------------
  // Edge cases
  // ---------------------------------------------------------------------------

  describe('edge cases', () => {
    it('subagent nestedTools starts as undefined (not empty array)', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Research',
      })

      // Before any child tools, nestedTools should be undefined (not [])
      const subagent = findSubagent(actor, 'task_1')
      expect(subagent).toBeDefined()
      expect(subagent!.nestedTools).toBeUndefined()

      actor.stop()
    })

    it('subagent completion preserves nestedTools', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Research',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Read',
        input: { path: '/docs.md' },
        parentToolUseId: 'task_1',
      })
      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool_a',
        result: 'content',
        isError: false,
        parentToolUseId: 'task_1',
      })

      // Complete the subagent itself
      actor.send({
        type: 'SUBAGENT_COMPLETE',
        toolId: 'task_1',
        isError: false,
        durationMs: 5000,
      })

      const subagent = findSubagent(actor, 'task_1')
      expect(subagent!.status).toBe('complete')
      // nestedTools should still be present after subagent completion
      expect(subagent!.nestedTools).toHaveLength(1)
      expect(subagent!.nestedTools![0].status).toBe('complete')

      actor.stop()
    })

    it('stream order: subagent appears before its child tools', () => {
      const actor = createStreamingActor()

      actor.send({
        type: 'SUBAGENT_START',
        toolId: 'task_1',
        agentType: 'oracle',
        description: 'Research',
      })

      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_a',
        name: 'Read',
        input: { path: '/docs.md' },
        parentToolUseId: 'task_1',
      })

      const stream = getStream(actor)
      const subagentIndex = stream.findIndex(
        (item: any) => item.type === 'subagent' && item.id === 'subagent_task_1'
      )
      const toolIndex = stream.findIndex(
        (item: any) => item.type === 'tool' && item.id === 'tool_a'
      )

      // Subagent should appear first in the stream
      expect(subagentIndex).toBeLessThan(toolIndex)

      actor.stop()
    })
  })
})
