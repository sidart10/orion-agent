/**
 * Activity Monitor Utilities
 *
 * Pure functions for deriving compact milestone data from ActivityItem arrays.
 * Used by TaskDetailPanel to render an inline activity summary instead of
 * the full ActivityStreamV3 component.
 *
 * Plan: MC-C (activity monitor)
 */

import type { ActivityItem, SubagentItem, ToolItem } from '@/components/chat/activity-types'
import { generateSummary } from '@/components/chat/ActivityStreamV3'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ActivityMilestones {
  /** One-line tool summary from generateSummary() */
  toolSummary: string
  /** Subagent events: started/completed with description */
  subagents: Array<{
    agentType: string
    description: string
    status: 'running' | 'complete' | 'error' | 'cancelled' | 'interrupted'
    durationMs?: number
  }>
  /** Total duration from first to last timestamp, in ms */
  totalDurationMs: number | null
  /** Whether any tool or subagent errored */
  hasErrors: boolean
  /** Total tool call count (excluding nested subagent tools) */
  toolCount: number
  /** Whether activity is still in progress (any tool running/pending) */
  isActive: boolean
}

// ---------------------------------------------------------------------------
// Empty result constant (avoid re-allocating on every call with [])
// ---------------------------------------------------------------------------

const EMPTY_MILESTONES: ActivityMilestones = {
  toolSummary: '',
  subagents: [],
  totalDurationMs: null,
  hasErrors: false,
  toolCount: 0,
  isActive: false,
}

// ---------------------------------------------------------------------------
// Core derivation
// ---------------------------------------------------------------------------

/**
 * Derive compact milestone data from a list of activity items.
 *
 * This is the main entry point: it summarises tool usage, extracts subagent
 * events, computes total duration, and flags errors / active state.
 */
export function deriveActivityMilestones(items: ActivityItem[]): ActivityMilestones {
  if (items.length === 0) return EMPTY_MILESTONES

  // 1. Tool summary via the shared utility (filters parentSubagentId internally)
  const toolSummary = generateSummary(items)

  // 2. Extract subagent milestones
  const subagents = items
    .filter((item): item is SubagentItem => item.type === 'subagent')
    .map((sa) => ({
      agentType: sa.agentType,
      description: sa.description,
      status: sa.status,
      durationMs: sa.durationMs,
    }))

  // 3. Compute total duration from earliest to latest timestamp
  const timestamps: number[] = []
  for (const item of items) {
    if (item.timestamp) timestamps.push(item.timestamp)
    if (item.type === 'tool') {
      const tool = item as ToolItem
      if (tool.startedAt) timestamps.push(tool.startedAt)
      if (tool.completedAt) timestamps.push(tool.completedAt)
    }
    if (item.type === 'subagent') {
      const sa = item as SubagentItem
      if (sa.startedAt) timestamps.push(sa.startedAt)
      if (sa.completedAt) timestamps.push(sa.completedAt)
    }
  }

  let totalDurationMs: number | null = null
  if (timestamps.length >= 2) {
    const min = Math.min(...timestamps)
    const max = Math.max(...timestamps)
    totalDurationMs = max - min
  }

  // 4. Error detection
  const hasErrors =
    items.some(
      (item) =>
        (item.type === 'tool' && (item as ToolItem).isError === true) ||
        (item.type === 'subagent' && (item as SubagentItem).status === 'error')
    )

  // 5. Top-level tool count (exclude tools belonging to a sub-agent)
  const toolCount = items.filter(
    (item) => item.type === 'tool' && !(item as ToolItem).parentSubagentId
  ).length

  // 6. Active state: any item still running or pending
  const isActive = items.some(
    (item) =>
      (item.type === 'tool' &&
        ((item as ToolItem).status === 'running' || (item as ToolItem).status === 'pending')) ||
      (item.type === 'subagent' && (item as SubagentItem).status === 'running')
  )

  return {
    toolSummary,
    subagents,
    totalDurationMs,
    hasErrors,
    toolCount,
    isActive,
  }
}
