/**
 * Session Serialization Helpers for StreamingSession
 *
 * Extracted from streaming-session.ts serialize() and restore() methods.
 * Contains the snapshot manipulation logic for warm/cold tier transitions.
 *
 * The serialize() and static restore() methods remain on StreamingSession
 * to avoid circular dependency. They delegate to these helpers for the
 * actual snapshot work.
 */

import { createActor, Actor } from 'xstate'
import { streamingMachine } from '@/machines/streamingMachine'
import { logger } from '@/lib/logger'
import type { SerializedSessionState } from '../session-storage'

/**
 * Serialize an XState actor's state into a SerializedSessionState.
 *
 * @param sessionId - The session ID
 * @param conversationId - The conversation ID
 * @param runtimeSessionId - Optional runtime session ID (serialized under
 *   the legacy `sdkSessionId` key — compat serializer boundary, Spec 7 B4)
 * @param actor - The XState actor to serialize
 * @param pendingUserMessage - Pending user message (if any)
 * @returns Serialized session state for warm tier storage
 */
export function serializeSessionState(
  sessionId: string,
  conversationId: string,
  runtimeSessionId: string | null,
  actor: Actor<typeof streamingMachine>,
  pendingUserMessage: SerializedSessionState['pendingUserMessage'],
): SerializedSessionState {
  // Get persisted snapshot from XState actor
  const snapshot = actor.getPersistedSnapshot() as {
    context?: {
      messages?: unknown[]
      activityStream?: import('@/components/chat/activity-types').ActivityItem[]
    }
  } | undefined

  return {
    sessionId,
    conversationId,
    // Compat serializer boundary: the persisted key stays `sdkSessionId` so
    // existing saved states restore unchanged (Spec 7 B4).
    sdkSessionId: runtimeSessionId,
    messages: (snapshot?.context?.messages as SerializedSessionState['messages']) ?? [],
    machineSnapshot: JSON.stringify(snapshot, (_, value) => {
      // Handle undefined values for JSON serialization
      return typeof value === 'undefined' ? null : value
    }),
    pendingUserMessage,
    lastAccessTime: Date.now(),
    serializedAt: Date.now(),
    // TIGER-1: Preserve activityStream for timeline UI
    activityStream: snapshot?.context?.activityStream ?? [],
  }
}

/**
 * Parse and validate a serialized machine snapshot.
 *
 * @param state - The serialized session state
 * @returns Parsed snapshot object
 * @throws Error if snapshot is corrupted or invalid
 */
export function parseAndValidateSnapshot(state: SerializedSessionState): unknown {
  let snapshot: unknown
  try {
    snapshot = JSON.parse(state.machineSnapshot)
  } catch {
    throw new Error(`Invalid snapshot for session ${state.sessionId}: JSON parse failed`)
  }

  // Validate snapshot integrity
  if (!snapshot || typeof snapshot !== 'object') {
    throw new Error(`Invalid snapshot for session ${state.sessionId}: snapshot is null or not an object`)
  }

  return snapshot
}

/**
 * Create a restored XState actor from a parsed snapshot.
 *
 * @param conversationId - The conversation ID for the actor input
 * @param snapshot - The parsed snapshot to restore from
 * @returns A started XState actor restored from the snapshot
 */
export function createRestoredActor(
  conversationId: string,
  snapshot: unknown,
): Actor<typeof streamingMachine> {
  // XState v5 CORRECT PATTERN: Create actor with persisted snapshot
  const actor = createActor(streamingMachine, {
    input: { conversationId },
    snapshot: snapshot,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Serialized state shape is dynamic
  } as any)

  // Start the restored actor
  actor.start()

  return actor
}

/**
 * Log the restoration summary.
 */
export function logRestoration(
  sessionId: string,
  messageCount: number,
  snapshot: unknown,
): void {
  logger.debug(
    `[StreamingSession] Restored session ${sessionId} ` +
    `(${messageCount} messages, state: ${(snapshot as { value?: unknown }).value})`
  )
}
