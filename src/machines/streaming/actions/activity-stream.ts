/**
 * Activity Stream Actions
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Actions that push/merge/finalize activity stream items.
 */

import { typedAssign as assign } from '../typed-assign'
import type {
  ThinkingItem,
  ToolItem,
  PermissionItem,
  TextItem,
  HookItem,
  ActivityItem,
  SubagentItem,
  NestedToolInfo,
} from '@/components/chat/activity-types'
import { formatToolArgs } from '@/lib/sdk/activity-stream-compat'
import { logger } from '@/lib/logger'

// =============================================================================
// Helpers
// =============================================================================

/** Type guard for ThinkingItem */
function isThinkingItem(item: ActivityItem): item is ThinkingItem {
  return item.type === 'thinking'
}

/**
 * Normalize activity items — historical/loaded items should never be streaming.
 * Used in finalization, restoration, and loading paths.
 */
export function normalizeThinkingItems(items: ActivityItem[]): ActivityItem[] {
  return items.map((item) => {
    if (isThinkingItem(item) && item.isStreaming) {
      return { ...item, isStreaming: false }
    }
    return item
  })
}

/**
 * Normalize restored items — marks stale running/pending tools and subagents
 * as 'interrupted' after an app restart. Only used in cold restore paths
 * (loadMessagesWithCleanup, restoreActivityStream), NOT during live streaming.
 */
export function normalizeRestoredItems(items: ActivityItem[]): ActivityItem[] {
  return normalizeThinkingItems(items).map((item) => {
    if (item.type === 'tool') {
      const tool = item as ToolItem
      if (tool.status === 'running' || tool.status === 'pending') {
        return { ...tool, status: 'interrupted' as const } satisfies ToolItem
      }
    }
    if (item.type === 'subagent') {
      const subagent = item as SubagentItem
      if (subagent.status === 'running') {
        // Also mark any nested running/pending tools as interrupted
        const nestedTools = subagent.nestedTools?.map((nt) =>
          nt.status === 'running' || nt.status === 'pending'
            ? { ...nt, status: 'interrupted' as const }
            : nt
        )
        return { ...subagent, status: 'interrupted' as const, nestedTools } satisfies SubagentItem
      }
    }
    return item
  })
}

// =============================================================================
// Activity Stream Actions (Epic: Compact Activity Stream)
// =============================================================================

/**
 * Push thinking to activity stream.
 * Merges consecutive thinking blocks while streaming.
 */
export const pushThinkingToStream = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'THINKING') return context.activityStream

    const stream = [...context.activityStream]
    const last = stream[stream.length - 1]

    // If last item is a streaming thinking block, append to it
    if (last?.type === 'thinking' && (last as ThinkingItem).isStreaming !== false) {
      const lastThinking = last as ThinkingItem
      stream[stream.length - 1] = {
        ...lastThinking,
        content: lastThinking.content + event.text,
      }
    } else {
      // Create new thinking block
      stream.push({
        type: 'thinking',
        id: `think_${Date.now()}`,
        content: event.text,
        timestamp: Date.now(),
        isStreaming: true,
      } as ThinkingItem)
    }

    return stream
  },
})

/**
 * Finalize thinking in stream when content arrives.
 * Called during thinking -> content transition.
 */
export const finalizeThinkingInStream = assign({
  activityStream: ({ context }) => {
    // Finalize ALL thinking blocks, not just the last one.
    // In agentic loops (think→tool→think→tool→answer), earlier thinking
    // blocks get orphaned with isStreaming:true if we only check the last item.
    return normalizeThinkingItems(context.activityStream)
  },
})

/**
 * Finalize text in stream when thinking/tool starts.
 * Marks all partial text items as complete.
 */
export const finalizeTextInStream = assign({
  activityStream: ({ context }) => {
    return context.activityStream.map((item) => {
      if (item.type === 'text' && (item as TextItem).isPartial) {
        return { ...item, isPartial: false }
      }
      return item
    })
  },
})

/** Push early tool detection to activity stream (no input yet) */
export const pushToolStartingToStream = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'TOOL_STARTING') return context.activityStream

    // Check if we already have this tool (TOOL_START may have arrived first)
    if (context.activityStream.find((item) => item.type === 'tool' && item.id === event.toolId)) {
      return context.activityStream
    }

    const parentId = event.parentToolUseId
    const isChildOfSubagent = !!parentId

    logger.debug('[streamingMachine] pushToolStartingToStream:', event.name)
    const newTool: ToolItem = {
      type: 'tool',
      id: event.toolId,
      name: event.name,
      args: '...', // Placeholder until TOOL_START arrives with full input
      rawInput: undefined, // No input yet at TOOL_STARTING phase
      status: 'pending', // Not yet running - waiting for full input
      timestamp: Date.now(),
      startedAt: Date.now(),
      parentSubagentId: isChildOfSubagent ? `subagent_${parentId}` : undefined,
    }

    // If child of subagent, also add to parent's nestedTools so it's visible immediately
    // (without this, the tool is hidden from flat list by parentSubagentId but absent from nestedTools)
    if (isChildOfSubagent) {
      return context.activityStream.map((item) => {
        if (item.type === 'subagent' && item.id === `subagent_${parentId}`) {
          const subagent = item as SubagentItem
          const nested = subagent.nestedTools || []
          return {
            ...subagent,
            nestedTools: [...nested, {
              id: event.toolId,
              name: event.name,
              status: 'pending' as const,
              startedAt: Date.now(),
            }],
          }
        }
        return item
      }).concat([newTool])
    }

    return [...context.activityStream, newTool]
  },
})

/** Push tool start to activity stream */
export const pushToolToStream = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'TOOL_START') return context.activityStream

    // Check if tool was already added by TOOL_STARTING - if so, update it
    const existingIndex = context.activityStream.findIndex(
      (item) => item.type === 'tool' && item.id === event.toolId
    )
    const parentId = event.parentToolUseId
    const isChildOfSubagent = !!parentId

    if (existingIndex !== -1) {
      // Update the existing tool with full input
      logger.debug('[streamingMachine] pushToolToStream: updating existing tool:', event.name)
      const stream = [...context.activityStream]
      stream[existingIndex] = {
        ...stream[existingIndex],
        args: formatToolArgs(event.input),
        rawInput: event.input,
        status: 'running',
        parentSubagentId: parentId ? `subagent_${parentId}` : (stream[existingIndex] as ToolItem).parentSubagentId,
      } as ToolItem

      if (isChildOfSubagent) {
        // Also update the parent subagent's nestedTools (add or upgrade pending → running)
        const updatedTool = stream[existingIndex] as ToolItem
        return stream.map((item) => {
          if (item.type === 'subagent' && item.id === `subagent_${parentId}`) {
            const subagent = item as SubagentItem
            const nested = subagent.nestedTools || []
            const existingNested = nested.find((nt) => nt.id === updatedTool.id)
            if (existingNested) {
              // Upgrade pending → running with full args (from TOOL_STARTING → TOOL_START)
              return {
                ...subagent,
                nestedTools: nested.map((nt) =>
                  nt.id === updatedTool.id
                    ? { ...nt, status: 'running' as const, args: formatToolArgs(event.input) }
                    : nt
                ),
              }
            }
            return {
              ...subagent,
              nestedTools: [...nested, {
                id: updatedTool.id,
                name: updatedTool.name,
                status: 'running' as const,
                args: formatToolArgs(event.input),
                startedAt: Date.now(),
              }],
            }
          }
          return item
        })
      }

      return stream
    }

    // New tool - add to stream
    logger.debug('[streamingMachine] pushToolToStream:', event.name, 'current stream size:', context.activityStream.length)

    const newTool: ToolItem = {
      type: 'tool',
      id: event.toolId,
      name: event.name,
      args: formatToolArgs(event.input),
      rawInput: event.input,
      status: 'running',
      timestamp: Date.now(),
      startedAt: Date.now(),
      parentSubagentId: isChildOfSubagent ? `subagent_${parentId}` : undefined,
    }

    if (isChildOfSubagent) {
      // Add to flat stream AND update parent subagent's nestedTools
      return context.activityStream.map((item) => {
        if (item.type === 'subagent' && item.id === `subagent_${parentId}`) {
          const subagent = item as SubagentItem
          const nested = subagent.nestedTools || []
          return {
            ...subagent,
            nestedTools: [...nested, {
              id: event.toolId,
              name: event.name,
              status: 'running' as const,
              args: formatToolArgs(event.input),
              startedAt: Date.now(),
            }],
          }
        }
        return item
      }).concat([newTool])
    }

    return [...context.activityStream, newTool]
  },
})

/** Update tool completion in activity stream */
export const updateToolInStream = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'TOOL_COMPLETE') return context.activityStream

    return context.activityStream.map((item) => {
      // Update the tool itself
      if (item.type === 'tool' && item.id === event.toolId) {
        return {
          ...item,
          status: event.isError ? 'error' : 'complete',
          result: event.result,
          isError: event.isError,
          completedAt: Date.now(),
        } as ToolItem
      }
      // Also update the nested tool entry in the parent subagent
      if (
        item.type === 'subagent' &&
        event.parentToolUseId &&
        item.id === `subagent_${event.parentToolUseId}`
      ) {
        const subagent = item as SubagentItem
        if (subagent.nestedTools) {
          return {
            ...subagent,
            nestedTools: subagent.nestedTools.map((nt) =>
              nt.id === event.toolId
                ? {
                    ...nt,
                    status: (event.isError ? 'error' : 'complete') as NestedToolInfo['status'],
                    isError: event.isError,
                    completedAt: Date.now(),
                  }
                : nt
            ),
          }
        }
      }
      return item
    })
  },
})

/** Push permission request to activity stream */
export const pushPermissionToStream = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'PERMISSION_REQUEST') return context.activityStream

    return [
      ...context.activityStream,
      {
        type: 'permission',
        id: `perm_${event.requestId}`,
        requestId: event.requestId,
        toolName: event.toolName,
        input: event.input,
        dangerLevel: event.dangerLevel,
        timestamp: Date.now(),
      } as PermissionItem,
    ]
  },
})

/** Update permission resolution in activity stream */
export const updatePermissionInStream = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'PERMISSION_RESPONDED') return context.activityStream

    return context.activityStream.map((item) => {
      if (
        item.type === 'permission' &&
        (item as PermissionItem).requestId === event.requestId
      ) {
        return {
          ...item,
          resolution: {
            decision: event.decision,
            timestamp: event.timestamp,
          },
        } as PermissionItem
      }
      return item
    })
  },
})

/** Mark running tools as errored in activity stream (C-1 / GAP-5) */
export const markToolsErroredInStream = assign({
  activityStream: ({ context }) => {
    return context.activityStream.map((item) => {
      if (item.type === 'tool' && (item as ToolItem).status === 'running') {
        return {
          ...item,
          status: 'error',
          completedAt: Date.now(),
        } as ToolItem
      }
      return item
    })
  },
})

/** Mark running tools as cancelled in activity stream */
export const markToolsCancelledInStream = assign({
  activityStream: ({ context }) => {
    return context.activityStream.map((item) => {
      if (item.type === 'tool' && (item as ToolItem).status === 'running') {
        return {
          ...item,
          status: 'cancelled',
          completedAt: Date.now(),
        } as ToolItem
      }
      return item
    })
  },
})

/**
 * Restore activity stream from persistence.
 * Replaces current stream with persisted items.
 * Works from ANY state (idle, complete, error).
 */
export const restoreActivityStream = assign({
  activityStream: ({ event }) => {
    if (event.type !== 'RESTORE_ACTIVITY_STREAM') return []
    // Normalize: historical items should never be streaming or stuck running
    return normalizeRestoredItems(event.items)
  },
})

/**
 * Push hook event to activity stream (Epic A5: Hooks Integration)
 * Hooks fire at lifecycle points and inject context or control permissions.
 */
export const pushHookToStream = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'HOOK_EVENT') return context.activityStream

    const hookItem: HookItem = {
      type: 'hook',
      id: `hook_${event.hookName}_${Date.now()}`,
      name: event.hookName,
      hookEventType: event.hookEventType,
      success: event.success,
      durationMs: event.durationMs,
      error: event.stderr,
      timestamp: Date.now(),
    }

    return [...context.activityStream, hookItem]
  },
})

/** Update tool progress (elapsed time) in activity stream */
export const updateToolProgressInStream = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'TOOL_PROGRESS') return context.activityStream

    return context.activityStream.map((item) => {
      if (item.type === 'tool' && item.id === event.toolId) {
        return { ...item, elapsedSeconds: event.elapsedSeconds }
      }
      // Also check nested tools in subagents -- guard with .some() first
      // to avoid creating new array references when no nested tool matches
      if (item.type === 'subagent' && item.nestedTools?.some(n => n.id === event.toolId)) {
        return {
          ...item,
          nestedTools: item.nestedTools.map((nested) =>
            nested.id === event.toolId
              ? { ...nested, elapsedSeconds: event.elapsedSeconds }
              : nested
          ),
        }
      }
      return item
    })
  },
})
