/**
 * delegations.ts — XState actions for CLI delegation events
 *
 * Phase 3: Unified Delegation Pipeline
 *
 * Handles CCW_CLI_OUTPUT events by inserting or updating DelegationItem
 * entries in the activityStream. Supports both streaming updates (running)
 * and post-completion summaries.
 */

import { typedAssign as assign } from '../typed-assign'
import type { DelegationItem } from '@/components/chat/activity-types'
import { toast } from 'sonner'

/**
 * Insert or update a delegation item in the activity stream.
 *
 * - First event for an executionId: insert new DelegationItem with status 'running'
 * - Subsequent events: update status, result, duration
 * - Completion event (status present): update to terminal state
 */
export const handleCliDelegation = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'CCW_CLI_OUTPUT') return context.activityStream

    const executionId = event.executionId as string | undefined
    const tool = event.tool as string | undefined
    const status = event.status as DelegationItem['status'] | undefined
    const summary = event.summary as string | undefined
    const durationMs = event.durationMs as number | undefined

    const delegationId = executionId || `dlg-${Date.now()}`
    const itemId = `delegation_${delegationId}`

    const existingIndex = context.activityStream.findIndex((item) => item.id === itemId)

    if (existingIndex >= 0) {
      // Update existing delegation item
      const existing = context.activityStream[existingIndex] as DelegationItem
      const updated: DelegationItem = {
        ...existing,
        status: status || existing.status,
        result: summary || existing.result,
        durationMs: durationMs ?? existing.durationMs,
      }
      const stream = [...context.activityStream]
      stream[existingIndex] = updated
      return stream
    }

    // Insert new delegation item
    const newItem: DelegationItem = {
      type: 'delegation',
      id: itemId,
      delegationId,
      tool: tool || 'unknown',
      description: summary || `Delegating to ${tool || 'CLI'}...`,
      status: status || 'running',
      result: summary,
      durationMs,
      executionId,
      timestamp: Date.now(),
    }

    return [...context.activityStream, newItem]
  },
})

/**
 * Handle background delegation completion (Phase 4).
 * Updates or inserts a delegation item with terminal status + fires toast notification.
 */
export const handleDelegationComplete = assign({
  activityStream: ({ context, event }) => {
    if (event.type !== 'DELEGATION_COMPLETE') return context.activityStream

    const delegationId = event.delegationId as string | undefined
    const executionId = event.executionId as string | undefined
    const tool = event.tool as string | undefined
    const status = (event.status as DelegationItem['status']) || 'completed'
    const summary = event.summary as string | undefined
    const durationMs = event.durationMs as number | undefined
    const exitCode = event.exitCode as number | undefined

    const id = delegationId || executionId || `dlg-${Date.now()}`
    const itemId = `delegation_${id}`

    // Fire toast notification — differentiate success vs failure
    if (status === 'failed') {
      toast.error(`${tool || 'CLI'} failed`, {
        description: summary?.slice(0, 100) || undefined,
        duration: 5000,
      })
    } else if (status === 'completed') {
      toast.success(`${tool || 'CLI'} completed`, {
        description: summary?.slice(0, 100) || undefined,
        duration: 4000,
      })
    }
    // 'stopped' = user-initiated cancel, no toast needed

    // Try both delegation_${delegationId} and delegation_${executionId} for lookup
    // because handleCliDelegation keys by executionId, but delegationId may differ
    let existingIndex = context.activityStream.findIndex((item) => item.id === itemId)
    if (existingIndex < 0 && executionId && executionId !== id) {
      existingIndex = context.activityStream.findIndex((item) => item.id === `delegation_${executionId}`)
    }
    if (existingIndex < 0 && delegationId && delegationId !== id) {
      existingIndex = context.activityStream.findIndex((item) => item.id === `delegation_${delegationId}`)
    }

    if (existingIndex >= 0) {
      const existing = context.activityStream[existingIndex] as DelegationItem
      const updated: DelegationItem = {
        ...existing,
        status,
        result: summary || existing.result,
        durationMs: durationMs ?? existing.durationMs,
        exitCode: exitCode ?? existing.exitCode,
      }
      const stream = [...context.activityStream]
      stream[existingIndex] = updated
      return stream
    }

    // Delegation not tracked yet — insert with terminal status
    const newItem: DelegationItem = {
      type: 'delegation',
      id: itemId,
      delegationId: id,
      tool: tool || 'unknown',
      description: summary || `Delegation ${status}`,
      status,
      result: summary,
      durationMs,
      executionId,
      exitCode,
      timestamp: Date.now(),
    }

    return [...context.activityStream, newItem]
  },
})
