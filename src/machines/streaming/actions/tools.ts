/**
 * Tool Actions
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Actions for tool start, complete, and cancellation.
 */

import { typedAssign as assign } from '../typed-assign'
import type { ToolUse } from '../types'
import { logger } from '@/lib/logger'

// =============================================================================
// Tool Actions
// =============================================================================

export const addToolUse = assign({
  toolUses: ({ context, event }) => {
    if (event.type !== 'TOOL_START') return context.toolUses
    // Deduplication guard: prevent duplicate tools if event arrives twice (race condition)
    if (context.toolUses.find((t) => t.id === event.toolId)) {
      if (process.env.NODE_ENV !== 'production') {
        logger.warn(`[streamingMachine] Ignoring duplicate TOOL_START: ${event.toolId}`)
      }
      return context.toolUses
    }
    const toolUse: ToolUse = {
      id: event.toolId,
      name: event.name,
      input: event.input,
      status: 'running',
    }
    return [...context.toolUses, toolUse]
  },
  // Also attach tool use to current assistant message for rendering (Bug 2 fix)
  messages: ({ context, event }) => {
    if (event.type !== 'TOOL_START') return context.messages
    const messages = [...context.messages]
    const lastMessage = messages[messages.length - 1]
    if (lastMessage && lastMessage.role === 'assistant') {
      const toolInfo = {
        id: event.toolId,
        name: event.name,
        status: 'running' as const,
        input: event.input,
        startedAt: Date.now(),
      }
      messages[messages.length - 1] = {
        ...lastMessage,
        toolUses: [...(lastMessage.toolUses || []), toolInfo],
      }
    }
    return messages
  },
})

export const completeToolUse = assign({
  toolUses: ({ context, event }) => {
    if (event.type !== 'TOOL_COMPLETE') return context.toolUses

    // Guard: warn if TOOL_COMPLETE references unknown toolId (hard to debug otherwise)
    const found = context.toolUses.find((tu) => tu.id === event.toolId)
    if (!found && process.env.NODE_ENV !== 'production') {
      logger.warn(`[streamingMachine] TOOL_COMPLETE for unknown tool: ${event.toolId}`)
    }

    return context.toolUses.map((tu) =>
      tu.id === event.toolId
        ? {
            ...tu,
            result: event.result,
            isError: event.isError,
            status: event.isError ? ('error' as const) : ('complete' as const),
          }
        : tu
    )
  },
  // Also update tool status in current assistant message (Bug 2 fix)
  messages: ({ context, event }) => {
    if (event.type !== 'TOOL_COMPLETE') return context.messages
    const messages = [...context.messages]
    const lastMessage = messages[messages.length - 1]
    if (lastMessage && lastMessage.role === 'assistant' && lastMessage.toolUses) {
      const newStatus = event.isError ? ('error' as const) : ('complete' as const)
      const completedAt = Date.now()
      messages[messages.length - 1] = {
        ...lastMessage,
        toolUses: lastMessage.toolUses.map((tu) => {
          if (tu.id !== event.toolId) return tu
          // Compute durationMs from timestamps (DRY - single source of truth)
          const durationMs = tu.startedAt ? completedAt - tu.startedAt : undefined
          return {
            ...tu,
            status: newStatus,
            result: event.result,
            isError: event.isError,
            completedAt,
            durationMs,
          }
        }),
      }
    }
    return messages
  },
})

/**
 * Mark all running tools as errored (system failure).
 * Used by ERROR transition — distinct from cancelled (user-initiated).
 * C-1 / GAP-5 tech debt fix.
 */
export const markToolsErrored = assign({
  toolUses: ({ context }) =>
    context.toolUses.map((tu) =>
      tu.status === 'running'
        ? { ...tu, status: 'error' as const }
        : tu
    ),
  messages: ({ context }) => {
    const messages = [...context.messages]
    const lastMessage = messages[messages.length - 1]
    if (lastMessage?.role === 'assistant' && lastMessage.toolUses) {
      messages[messages.length - 1] = {
        ...lastMessage,
        isStreaming: false,
        toolUses: lastMessage.toolUses.map((tu) =>
          tu.status === 'running'
            ? { ...tu, status: 'error' as const }
            : tu
        ),
      }
    }
    return messages
  },
  requestId: () => null,
})

export const markToolsCancelled = assign({
  toolUses: ({ context }) =>
    context.toolUses.map((tu) =>
      tu.status === 'running'
        ? { ...tu, status: 'cancelled' as const }
        : tu
    ),
  messages: ({ context }) => {
    const messages = [...context.messages]
    const lastMessage = messages[messages.length - 1]
    if (lastMessage?.role === 'assistant' && lastMessage.toolUses) {
      messages[messages.length - 1] = {
        ...lastMessage,
        isStreaming: false,
        toolUses: lastMessage.toolUses.map((tu) =>
          tu.status === 'running'
            ? { ...tu, status: 'cancelled' as const }
            : tu
        ),
      }
    }
    return messages
  },
  requestId: () => null,
})
