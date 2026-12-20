/**
 * Checkpoint IPC Functions
 * File Checkpointing: Gap 5 - Event Listeners and IPC
 *
 * Functions for subscribing to checkpoint events.
 */

import { listen } from '@tauri-apps/api/event'
import { requestRegistry } from '@/lib/ipc/request-registry'
import { useCheckpointStore } from '@/stores/checkpointStore'
import { logger } from '@/lib/logger'

// =============================================================================
// Types
// =============================================================================

interface CheckpointTrackedPayload {
  requestId: string
  userMessageId: string
  timestamp: number
}

interface RewindResultPayload {
  canRewind: boolean
  filesChanged?: string[]
  dryRun?: boolean
  error?: string
}

// =============================================================================
// Event Subscription
// =============================================================================

/**
 * Subscribe to checkpoint events from Rust backend.
 * Returns cleanup function to unsubscribe.
 */
export async function subscribeToCheckpointEvents(): Promise<() => void> {
  const unlistenFns: (() => void)[] = []

  // Subscribe to checkpoint/tracked events
  const unlistenTracked = await listen<CheckpointTrackedPayload>(
    'orion://checkpoint/tracked',
    (event) => {
      handleTrackedEvent(event.payload)
    }
  )
  unlistenFns.push(unlistenTracked)

  // Subscribe to checkpoint/rewind-result events
  const unlistenRewindResult = await listen<RewindResultPayload>(
    'orion://checkpoint/rewind-result',
    (event) => {
      handleRewindResultEvent(event.payload)
    }
  )
  unlistenFns.push(unlistenRewindResult)

  // Return cleanup function
  return () => {
    unlistenFns.forEach((unlisten) => unlisten())
  }
}

// =============================================================================
// Event Handlers
// =============================================================================

function handleTrackedEvent(payload: CheckpointTrackedPayload | null | undefined): void {
  // Validate payload exists
  if (!payload) {
    logger.error('[checkpoint] Missing payload in tracked event')
    return
  }

  const { requestId, userMessageId, timestamp } = payload

  // Validate userMessageId
  if (!userMessageId) {
    logger.error('[checkpoint] Missing userMessageId in tracked event')
    return
  }

  // Resolve conversationId from requestId
  const conversationId = requestRegistry.getConversationId(requestId)
  if (!conversationId) {
    logger.warn(`[checkpoint] No conversationId found for requestId: ${requestId}`)
    return
  }

  // Ensure timestamp is a number
  const numericTimestamp = typeof timestamp === 'number' ? timestamp : Date.now()

  // Add checkpoint to store
  const store = useCheckpointStore.getState()
  store.addCheckpoint(conversationId, {
    userMessageId,
    timestamp: numericTimestamp,
  })
}

function handleRewindResultEvent(payload: RewindResultPayload | null | undefined): void {
  const store = useCheckpointStore.getState()

  // Always clear rewinding state
  store.setRewinding(false)

  if (!payload) {
    return
  }

  // Coerce canRewind to boolean
  const canRewind = Boolean(payload.canRewind)

  // Set error if present
  if (payload.error) {
    store.setRewindError(payload.error)
  }

  // Set result
  store.setLastRewindResult({
    canRewind,
    filesChanged: payload.filesChanged,
    dryRun: payload.dryRun,
    error: payload.error,
  })
}
