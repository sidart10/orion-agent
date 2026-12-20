/**
 * Subagent Actions Tests
 * Phase 3: Frontend wiring for Task progress events
 *
 * Tests handleTaskStarted and handleTaskProgress actions
 * that correlate SDK task_notification events with existing SubAgentInfo entries.
 */

import { describe, it, expect } from 'vitest'
import type { SubAgentInfo } from '@/components/chat/activity-types'
import type { SubagentItem, ActivityItem } from '@/components/chat/activity-types'
import {
  handleTaskStarted,
  handleTaskProgress,
  completeSubAgent,
} from '@/machines/streaming/actions/subagents'

// =============================================================================
// Test Data Factories
// =============================================================================

function createSubAgentInfo(overrides: Partial<SubAgentInfo> = {}): SubAgentInfo {
  return {
    id: 'toolu_abc123',
    agentType: 'researcher',
    description: 'Searching for relevant files',
    status: 'running',
    startedAt: Date.now(),
    ...overrides,
  }
}

function createSubagentActivityItem(overrides: Partial<SubagentItem> = {}): SubagentItem {
  return {
    id: 'subagent_toolu_abc123',
    type: 'subagent',
    agentType: 'researcher',
    description: 'Searching for relevant files',
    status: 'running',
    timestamp: Date.now(),
    startedAt: Date.now(),
    ...overrides,
  }
}

function createMockContext(overrides: {
  subAgents?: SubAgentInfo[]
  activityStream?: ActivityItem[]
} = {}) {
  return {
    subAgents: overrides.subAgents ?? [createSubAgentInfo()],
    activityStream: overrides.activityStream ?? [createSubagentActivityItem()],
  }
}

// =============================================================================
// Helper: Extract assign updater results
// =============================================================================

/**
 * XState v5 assign() via setup().assign() returns a function with:
 *   .type = 'xstate.assign'
 *   .assignment = { prop: ({ context, event }) => newValue, ... }
 *
 * This helper extracts and invokes the assignment functions for unit testing.
 */
function runAssignAction<T>(
  action: unknown,
  property: string,
  context: unknown,
  event: unknown
): T {
  const actionObj = action as {
    type: string
    assignment: Record<string, (args: { context: unknown; event: unknown }) => unknown>
  }

  const assignmentFn = actionObj.assignment[property]
  if (!assignmentFn || typeof assignmentFn !== 'function') {
    throw new Error(`No assignment function found for property "${property}" in action`)
  }

  return assignmentFn({ context, event }) as T
}

// =============================================================================
// handleTaskStarted Tests
// =============================================================================

describe('handleTaskStarted', () => {
  it('should update subAgent with matching toolUseId with taskId', () => {
    const context = createMockContext()
    const event = {
      type: 'TASK_STARTED' as const,
      taskId: 'task_xyz789',
      toolUseId: 'toolu_abc123',
      agentType: 'researcher',
    }

    const result = runAssignAction<SubAgentInfo[]>(
      handleTaskStarted,
      'subAgents',
      context,
      event
    )

    expect(result).toHaveLength(1)
    expect(result[0].taskId).toBe('task_xyz789')
    // Other fields should be preserved
    expect(result[0].id).toBe('toolu_abc123')
    expect(result[0].agentType).toBe('researcher')
    expect(result[0].status).toBe('running')
  })

  it('should not modify subAgents when toolUseId does not match', () => {
    const context = createMockContext()
    const event = {
      type: 'TASK_STARTED' as const,
      taskId: 'task_xyz789',
      toolUseId: 'toolu_NOMATCH',
      agentType: 'writer',
    }

    const result = runAssignAction<SubAgentInfo[]>(
      handleTaskStarted,
      'subAgents',
      context,
      event
    )

    expect(result).toHaveLength(1)
    expect(result[0].taskId).toBeUndefined()
    expect(result[0].id).toBe('toolu_abc123')
  })

  it('should not modify subAgents when toolUseId is undefined', () => {
    const context = createMockContext()
    const event = {
      type: 'TASK_STARTED' as const,
      taskId: 'task_xyz789',
      toolUseId: undefined,
      agentType: 'researcher',
    }

    const result = runAssignAction<SubAgentInfo[]>(
      handleTaskStarted,
      'subAgents',
      context,
      event
    )

    // When toolUseId is undefined, we return context.subAgents unchanged
    expect(result).toEqual(context.subAgents)
  })

  it('should update activityStream subagent item with taskId', () => {
    const context = createMockContext()
    const event = {
      type: 'TASK_STARTED' as const,
      taskId: 'task_xyz789',
      toolUseId: 'toolu_abc123',
      agentType: 'researcher',
    }

    const result = runAssignAction<ActivityItem[]>(
      handleTaskStarted,
      'activityStream',
      context,
      event
    )

    expect(result).toHaveLength(1)
    const item = result[0] as SubagentItem
    expect(item.type).toBe('subagent')
    // Activity stream should not be modified by taskStarted (no taskId on SubagentItem)
    // The taskId correlation is only needed on SubAgentInfo for progress matching
  })

  it('should handle multiple subAgents and only update the matching one', () => {
    const agent1 = createSubAgentInfo({ id: 'toolu_first', agentType: 'writer' })
    const agent2 = createSubAgentInfo({ id: 'toolu_second', agentType: 'analyst' })
    const context = createMockContext({ subAgents: [agent1, agent2] })
    const event = {
      type: 'TASK_STARTED' as const,
      taskId: 'task_xyz789',
      toolUseId: 'toolu_second',
      agentType: 'analyst',
    }

    const result = runAssignAction<SubAgentInfo[]>(
      handleTaskStarted,
      'subAgents',
      context,
      event
    )

    expect(result).toHaveLength(2)
    expect(result[0].taskId).toBeUndefined()
    expect(result[1].taskId).toBe('task_xyz789')
  })
})

// =============================================================================
// handleTaskProgress Tests
// =============================================================================

describe('handleTaskProgress', () => {
  it('should update subAgent with matching toolUseId with progress data', () => {
    const context = createMockContext()
    const event = {
      type: 'TASK_PROGRESS' as const,
      taskId: 'task_xyz789',
      toolUseId: 'toolu_abc123',
      toolUses: 5,
      durationMs: 3200,
      summary: 'Reading configuration files',
    }

    const result = runAssignAction<SubAgentInfo[]>(
      handleTaskProgress,
      'subAgents',
      context,
      event
    )

    expect(result).toHaveLength(1)
    expect(result[0].toolUses).toBe(5)
    expect(result[0].progressSummary).toBe('Reading configuration files')
    // Preserve existing fields
    expect(result[0].id).toBe('toolu_abc123')
    expect(result[0].status).toBe('running')
  })

  it('should fall back to taskId matching when toolUseId is not present', () => {
    const agent = createSubAgentInfo({ taskId: 'task_xyz789' })
    const context = createMockContext({ subAgents: [agent] })
    const event = {
      type: 'TASK_PROGRESS' as const,
      taskId: 'task_xyz789',
      toolUseId: undefined,
      toolUses: 3,
      summary: 'Analyzing results',
    }

    const result = runAssignAction<SubAgentInfo[]>(
      handleTaskProgress,
      'subAgents',
      context,
      event
    )

    expect(result).toHaveLength(1)
    expect(result[0].toolUses).toBe(3)
    expect(result[0].progressSummary).toBe('Analyzing results')
  })

  it('should not modify subAgents when no match found', () => {
    const context = createMockContext()
    const event = {
      type: 'TASK_PROGRESS' as const,
      taskId: 'task_NOMATCH',
      toolUseId: 'toolu_NOMATCH',
      toolUses: 2,
      summary: 'Doing something',
    }

    const result = runAssignAction<SubAgentInfo[]>(
      handleTaskProgress,
      'subAgents',
      context,
      event
    )

    expect(result).toHaveLength(1)
    expect(result[0].toolUses).toBeUndefined()
    expect(result[0].progressSummary).toBeUndefined()
  })

  it('should update activityStream subagent item with progress data', () => {
    const context = createMockContext()
    const event = {
      type: 'TASK_PROGRESS' as const,
      taskId: 'task_xyz789',
      toolUseId: 'toolu_abc123',
      toolUses: 7,
      summary: 'Compiling output',
    }

    const result = runAssignAction<ActivityItem[]>(
      handleTaskProgress,
      'activityStream',
      context,
      event
    )

    expect(result).toHaveLength(1)
    const item = result[0] as SubagentItem
    expect(item.type).toBe('subagent')
    expect(item.progressSummary).toBe('Compiling output')
    expect(item.toolUses).toBe(7)
  })

  it('should prefer toolUseId over taskId when both match different agents', () => {
    const agent1 = createSubAgentInfo({ id: 'toolu_first', taskId: 'task_xyz789' })
    const agent2 = createSubAgentInfo({ id: 'toolu_second', taskId: 'task_other' })
    const context = createMockContext({ subAgents: [agent1, agent2] })
    const event = {
      type: 'TASK_PROGRESS' as const,
      taskId: 'task_xyz789',
      toolUseId: 'toolu_second',
      toolUses: 4,
      summary: 'Writing output',
    }

    const result = runAssignAction<SubAgentInfo[]>(
      handleTaskProgress,
      'subAgents',
      context,
      event
    )

    // toolUseId match wins: agent2 gets updated, not agent1
    expect(result[0].toolUses).toBeUndefined()
    expect(result[1].toolUses).toBe(4)
    expect(result[1].progressSummary).toBe('Writing output')
  })

  it('should update progress incrementally (overwrite previous values)', () => {
    const agent = createSubAgentInfo({
      toolUses: 2,
      progressSummary: 'Old summary',
    })
    const context = createMockContext({ subAgents: [agent] })
    const event = {
      type: 'TASK_PROGRESS' as const,
      taskId: 'task_xyz789',
      toolUseId: 'toolu_abc123',
      toolUses: 8,
      summary: 'New progress update',
    }

    const result = runAssignAction<SubAgentInfo[]>(
      handleTaskProgress,
      'subAgents',
      context,
      event
    )

    expect(result[0].toolUses).toBe(8)
    expect(result[0].progressSummary).toBe('New progress update')
  })
})

// =============================================================================
// completeSubAgent Tests (cancelled precedence — acceptance criterion #1)
// =============================================================================

describe('completeSubAgent', () => {
  it('should set status to cancelled (NOT error) when cancelled:true even if isError:true', () => {
    const context = createMockContext()
    const event = {
      type: 'SUBAGENT_COMPLETE' as const,
      toolId: 'toolu_abc123',
      agentId: 'agent_researcher',
      sessionId: 'sess_1',
      isError: true,
      durationMs: 1200,
      cancelled: true,
    }

    // subAgents array: cancelled WINS over isError
    const subAgents = runAssignAction<SubAgentInfo[]>(
      completeSubAgent,
      'subAgents',
      context,
      event
    )
    expect(subAgents).toHaveLength(1)
    expect(subAgents[0].id).toBe('toolu_abc123')
    expect(subAgents[0].status).toBe('cancelled')

    // activityStream item: cancelled WINS over isError too (dual-array consistency)
    const activityStream = runAssignAction<ActivityItem[]>(
      completeSubAgent,
      'activityStream',
      context,
      event
    )
    expect(activityStream).toHaveLength(1)
    const item = activityStream[0] as SubagentItem
    expect(item.type).toBe('subagent')
    expect(item.id).toBe('subagent_toolu_abc123')
    expect(item.status).toBe('cancelled')
  })

  it('should still set status to error when cancelled:false and isError:true (no regression)', () => {
    const context = createMockContext()
    const event = {
      type: 'SUBAGENT_COMPLETE' as const,
      toolId: 'toolu_abc123',
      agentId: 'agent_researcher',
      sessionId: 'sess_1',
      isError: true,
      durationMs: 1200,
      cancelled: false,
    }

    const subAgents = runAssignAction<SubAgentInfo[]>(
      completeSubAgent,
      'subAgents',
      context,
      event
    )
    expect(subAgents[0].status).toBe('error')

    const activityStream = runAssignAction<ActivityItem[]>(
      completeSubAgent,
      'activityStream',
      context,
      event
    )
    expect((activityStream[0] as SubagentItem).status).toBe('error')
  })

  it('should set status to complete when neither cancelled nor isError', () => {
    const context = createMockContext()
    const event = {
      type: 'SUBAGENT_COMPLETE' as const,
      toolId: 'toolu_abc123',
      agentId: 'agent_researcher',
      sessionId: 'sess_1',
      isError: false,
      durationMs: 800,
      cancelled: false,
    }

    const subAgents = runAssignAction<SubAgentInfo[]>(
      completeSubAgent,
      'subAgents',
      context,
      event
    )
    expect(subAgents[0].status).toBe('complete')

    const activityStream = runAssignAction<ActivityItem[]>(
      completeSubAgent,
      'activityStream',
      context,
      event
    )
    expect((activityStream[0] as SubagentItem).status).toBe('complete')
  })
})
