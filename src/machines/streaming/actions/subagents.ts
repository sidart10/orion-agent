/**
 * Subagent Actions
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Actions for subagent start/complete tracking.
 */

import { typedAssign as assign } from '../typed-assign'
import type { SubAgentInfo, SubAgentStatus } from '@/components/chat/activity-types'
import type { SubagentItem } from '@/components/chat/activity-types'

// =============================================================================
// Subagent Actions (Epic A5: Subagents Integration)
// =============================================================================

/**
 * Add a new subagent to tracking when Task tool starts.
 * Creates SubAgentInfo with 'running' status.
 * Also pushes to activityStream for timeline display.
 */
export const addSubAgent = assign({
  subAgents: ({ context, event }) => {
    if (event.type !== 'SUBAGENT_START') return context.subAgents
    const newSubAgent: SubAgentInfo = {
      id: event.toolId,
      agentType: event.agentType,
      description: event.description,
      status: 'running',
      startedAt: Date.now(),
      isBackground: event.isBackground,
    }
    return [...context.subAgents, newSubAgent]
  },
  activityStream: ({ context, event }) => {
    if (event.type !== 'SUBAGENT_START') return context.activityStream

    const subagentItem: SubagentItem = {
      type: 'subagent',
      id: `subagent_${event.toolId}`,
      agentType: event.agentType,
      description: event.description,
      status: 'running',
      timestamp: Date.now(),
      startedAt: Date.now(),
      isBackground: event.isBackground,
    }

    return [...context.activityStream, subagentItem]
  },
})

/**
 * Complete a subagent when Task tool finishes.
 * Updates status and captures agentId/sessionId for resumption (A5.11).
 * Also updates activityStream for timeline display.
 */
export const completeSubAgent = assign({
  subAgents: ({ context, event }) => {
    if (event.type !== 'SUBAGENT_COMPLETE') return context.subAgents
    return context.subAgents.map((agent) =>
      agent.id === event.toolId
        ? {
            ...agent,
            status: event.cancelled
              ? ('cancelled' as const)
              : event.isError
                ? ('error' as const)
                : ('complete' as const),
            isError: event.isError,
            completedAt: Date.now(),
            durationMs: event.durationMs,
            // A5.11: Capture for resumption
            agentId: event.agentId,
            sessionId: event.sessionId,
          }
        : agent
    )
  },
  activityStream: ({ context, event }) => {
    if (event.type !== 'SUBAGENT_COMPLETE') return context.activityStream

    // Find and update the matching subagent item in activityStream
    return context.activityStream.map((item) => {
      if (item.type === 'subagent' && item.id === `subagent_${event.toolId}`) {
        const subagentItem = item as SubagentItem
        return {
          ...subagentItem,
          status: event.cancelled
            ? ('cancelled' as const)
            : event.isError
              ? ('error' as const)
              : ('complete' as const),
          isError: event.isError,
          completedAt: Date.now(),
          durationMs: event.durationMs,
        } as SubagentItem
      }
      return item
    })
  },
  // Track last agentId for quick access during resumption
  lastAgentId: ({ context, event }) => {
    if (event.type !== 'SUBAGENT_COMPLETE') return context.lastAgentId
    return event.agentId ?? context.lastAgentId
  },
})

// =============================================================================
// Task Progress Actions (Phase 3: Agent Robustness)
// =============================================================================

/**
 * Handle task started -- update SubAgentInfo with taskId for correlation.
 * Uses toolUseId to match against existing subAgents (which key by toolId as `id`).
 */
export const handleTaskStarted = assign({
  subAgents: ({ context, event }) => {
    if (event.type !== 'TASK_STARTED' || !event.toolUseId) return context.subAgents
    return context.subAgents.map((agent) =>
      agent.id === event.toolUseId
        ? { ...agent, taskId: event.taskId }
        : agent
    )
  },
  activityStream: ({ context, event }) => {
    if (event.type !== 'TASK_STARTED' || !event.toolUseId) return context.activityStream
    return context.activityStream
  },
})

/**
 * Handle task progress -- update SubAgentInfo with progress data.
 * Matches by toolUseId (preferred) or taskId (fallback).
 * Also updates the corresponding SubagentItem in activityStream.
 */
export const handleTaskProgress = assign({
  subAgents: ({ context, event }) => {
    if (event.type !== 'TASK_PROGRESS') return context.subAgents
    // Construct progress text: prefer AI summary, fallback to last tool name
    const progressSummary = event.summary
      || (event.lastToolName ? `Using ${event.lastToolName}...` : undefined)
    return context.subAgents.map((agent) => {
      const matches = event.toolUseId
        ? agent.id === event.toolUseId
        : agent.taskId === event.taskId
      if (!matches) return agent
      return {
        ...agent,
        toolUses: event.toolUses,
        progressSummary,
      }
    })
  },
  activityStream: ({ context, event }) => {
    if (event.type !== 'TASK_PROGRESS') return context.activityStream
    const progressSummary = event.summary
      || (event.lastToolName ? `Using ${event.lastToolName}...` : undefined)

    return context.activityStream.map((item) => {
      if (item.type !== 'subagent') return item
      const subagentItem = item as SubagentItem
      // Match by toolUseId (activity stream uses `subagent_${toolId}` as id)
      const activityId = event.toolUseId ? `subagent_${event.toolUseId}` : null
      const matches = activityId
        ? subagentItem.id === activityId
        : false // taskId matching not supported on activity items (no taskId field)
      if (!matches) return item
      return {
        ...subagentItem,
        progressSummary,
        toolUses: event.toolUses,
      } as SubagentItem
    })
  },
})

// =============================================================================
// Task Notification (SDK 0.2.76: Background agent completed/failed/stopped)
// =============================================================================

const NOTIFICATION_STATUS_MAP: Record<string, SubAgentStatus> = {
  completed: 'complete',
  failed: 'error',
  stopped: 'cancelled',
}

export const handleTaskNotification = assign({
  subAgents: ({ context, event }) => {
    if (event.type !== 'TASK_NOTIFICATION') return context.subAgents
    const newStatus = NOTIFICATION_STATUS_MAP[event.status] || 'error'
    return context.subAgents.map((agent) => {
      const matches = event.toolUseId
        ? agent.id === event.toolUseId
        : agent.taskId === event.taskId
      if (!matches) return agent
      return {
        ...agent,
        status: newStatus,
        completedAt: Date.now(),
        durationMs: event.durationMs,
        progressSummary: event.summary || agent.progressSummary,
        toolUses: event.toolUses ?? agent.toolUses,
      }
    })
  },
  activityStream: ({ context, event }) => {
    if (event.type !== 'TASK_NOTIFICATION') return context.activityStream
    const newStatus = NOTIFICATION_STATUS_MAP[event.status] || 'error'
    return context.activityStream.map((item) => {
      if (item.type !== 'subagent') return item
      const subagentItem = item as SubagentItem
      const activityId = event.toolUseId ? `subagent_${event.toolUseId}` : null
      const matches = activityId
        ? subagentItem.id === activityId
        : false
      if (!matches) return item
      return {
        ...subagentItem,
        status: newStatus,
        completedAt: Date.now(),
        durationMs: event.durationMs,
        progressSummary: event.summary || subagentItem.progressSummary,
        toolUses: event.toolUses ?? subagentItem.toolUses,
      } as SubagentItem
    })
  },
})
