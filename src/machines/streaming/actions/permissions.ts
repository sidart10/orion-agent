/**
 * Permission Actions
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Actions for permission request/response handling.
 */

import { typedAssign as assign } from '../typed-assign'
import type { PermissionHistoryEntry, ToolUse } from '../types'
import type { ToolItem } from '@/components/chat/activity-types'

// =============================================================================
// Permission Actions (Phase 5: Epic A2)
// =============================================================================

/**
 * Add a pending permission request to the Map.
 * Runs in parallel to streaming - does not interrupt state.
 */
export const addPendingPermission = assign({
  pendingPermissions: ({ context, event }) => {
    if (event.type !== 'PERMISSION_REQUEST') return context.pendingPermissions
    const newMap = new Map(context.pendingPermissions)
    newMap.set(event.requestId, {
      requestId: event.requestId,
      toolId: event.toolId,
      resourceObligations: event.resourceObligations ?? null,
      toolName: event.toolName,
      toolKey: event.toolKey,
      serverName: event.serverName,
      projectPath: event.projectPath,
      accessMode: event.accessMode,
      input: event.input,
      dangerLevel: event.dangerLevel,
      dangerPatterns: event.dangerPatterns,
      conversationId: event.conversationId,
    })
    return newMap
  },
})

/**
 * Update tool status to 'awaitingPermission' when permission is requested.
 */
export const setToolAwaitingPermission = assign({
  toolUses: ({ context, event }) => {
    if (event.type !== 'PERMISSION_REQUEST') return context.toolUses
    return context.toolUses.map((tu) =>
      tu.id === event.toolId
        ? { ...tu, status: 'awaitingPermission' as const }
        : tu
    )
  },
  messages: ({ context, event }) => {
    if (event.type !== 'PERMISSION_REQUEST') return context.messages
    const messages = [...context.messages]
    const lastMessage = messages[messages.length - 1]
    if (lastMessage?.role === 'assistant' && lastMessage.toolUses) {
      messages[messages.length - 1] = {
        ...lastMessage,
        toolUses: lastMessage.toolUses.map((tu) =>
          tu.id === event.toolId
            ? { ...tu, status: 'awaitingPermission' as const }
            : tu
        ),
      }
    }
    return messages
  },
})

/**
 * Remove a pending permission request after user responds.
 */
export const removePendingPermission = assign({
  pendingPermissions: ({ context, event }) => {
    if (event.type !== 'PERMISSION_RESPONDED') {
      return context.pendingPermissions
    }
    const newMap = new Map(context.pendingPermissions)
    newMap.delete(event.requestId)
    return newMap
  },
})

/**
 * Update tool status after permission response.
 * - 'allow' -> 'running' (tool continues)
 * - 'deny' -> 'cancelled' (tool stops)
 */
export const updateToolAfterPermission = assign({
  toolUses: ({ context, event }) => {
    if (event.type !== 'PERMISSION_RESPONDED') return context.toolUses
    // Find the permission request to get the toolId
    const permission = context.pendingPermissions.get(event.requestId)
    if (!permission) return context.toolUses

    const newStatus = event.decision === 'allow' ? 'running' : 'cancelled'
    return context.toolUses.map((tu) =>
      tu.id === permission.toolId
        ? { ...tu, status: newStatus as ToolUse['status'] }
        : tu
    )
  },
  messages: ({ context, event }) => {
    if (event.type !== 'PERMISSION_RESPONDED') return context.messages
    const permission = context.pendingPermissions.get(event.requestId)
    if (!permission) return context.messages

    const newStatus = event.decision === 'allow' ? 'running' : 'cancelled'
    const messages = [...context.messages]
    const lastMessage = messages[messages.length - 1]
    if (lastMessage?.role === 'assistant' && lastMessage.toolUses) {
      messages[messages.length - 1] = {
        ...lastMessage,
        toolUses: lastMessage.toolUses.map((tu) =>
          tu.id === permission.toolId
            ? { ...tu, status: newStatus as 'running' | 'cancelled' }
            : tu
        ),
      }
    }
    return messages
  },
})

/**
 * Add entry to permission history after user responds.
 */
export const addPermissionHistory = assign({
  permissionHistory: ({ context, event }) => {
    if (event.type !== 'PERMISSION_RESPONDED') return context.permissionHistory
    const permission = context.pendingPermissions.get(event.requestId)
    const entry: PermissionHistoryEntry = {
      requestId: event.requestId,
      toolName: permission?.toolName ?? 'unknown',
      decision: event.decision,
      timestamp: event.timestamp,
    }
    return [...context.permissionHistory, entry]
  },
})

/**
 * Add memory hit entry to permission history.
 * Memory hits don't go to pendingPermissions - tool continues immediately.
 */
export const addPermissionMemoryHitHistory = assign({
  permissionHistory: ({ context, event }) => {
    if (event.type !== 'PERMISSION_MEMORY_HIT') return context.permissionHistory
    const entry: PermissionHistoryEntry = {
      requestId: event.requestId,
      toolName: event.toolName,
      decision: 'memory_hit',
      timestamp: event.timestamp,
      memorySource: event.memorySource,
    }
    return [...context.permissionHistory, entry]
  },
})

/**
 * Mark tool as auto-allowed in activity stream.
 * Epic: Activity Stream Enhancements - permissionMemoryHit indicator
 */
export const markToolAsAutoAllowed = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'PERMISSION_MEMORY_HIT') return context.activityStream

    // Find the tool in activity stream by toolId
    const toolIndex = context.activityStream.findIndex(
      (item) => item.type === 'tool' && item.id === event.toolId
    )

    // If no matching tool found (race condition), skip silently
    if (toolIndex === -1) return context.activityStream

    // Clone and update the tool item
    const updatedStream = [...context.activityStream]
    const toolItem = updatedStream[toolIndex] as ToolItem
    updatedStream[toolIndex] = {
      ...toolItem,
      wasAutoAllowed: true,
    }

    return updatedStream
  },
})
