/**
 * Conversation Persistence for StreamingSession
 *
 * Extracted from streaming-session.ts saveConversationTurn() method.
 * Handles saving user + assistant message pairs to the database atomically.
 *
 * Module-level imports use the same paths as the original file so
 * test mocks intercept them identically.
 */

import { saveConversationTurn, formatTimestamp } from '@/lib/ipc/conversation'
import { truncateActivityStream } from './activity-stream-guard'
import { logger } from '@/lib/logger'
import type { ChatMessage } from '@/machines/streamingMachine'
import { streamingMachine } from '@/machines/streamingMachine'
import type { Actor } from 'xstate'

// Re-export TokenUsage from tauri-event-handlers for convenience
// (the type is defined there since it's first needed by the event context)
export type { TokenUsage } from './tauri-event-handlers'

/**
 * Save a conversation turn (user message + assistant reply) to the database.
 *
 * Returns true if the save succeeded, false otherwise.
 * The caller should clear pendingUserMessage on true.
 *
 * @param conversationId - The conversation this turn belongs to
 * @param pendingUserMessage - The user message captured at send() time
 * @param actor - XState actor to read current assistant message from
 * @param runtimeSessionId - Optional runtime session id for continuity
 *   (persisted under the legacy `sessionId` wire key — compat boundary)
 * @param tokenUsage - Optional token/cost metrics for the turn
 */
export async function saveConversationTurnToDb(
  conversationId: string,
  pendingUserMessage: ChatMessage | null,
  actor: Actor<typeof streamingMachine>,
  _compatibilitySessionId?: string,
  tokenUsage?: {
    costUsd?: number
    tokenCount?: number
    durationMs?: number
    stopReason?: string
    inputTokens?: number
    outputTokens?: number
    cacheCreationTokens?: number
    cacheReadTokens?: number
  },
  options?: {
    /** Read activityStream from XState context instead of the message object.
     *  Use for intermediate saves and cancel saves where finalizeMessage hasn't run yet. */
    readActivityStreamFromContext?: boolean
  },
): Promise<boolean> {
  // Skip if no pending user message
  if (!pendingUserMessage) {
    if (process.env.NODE_ENV !== 'production') {
      logger.warn('[StreamingSession] saveConversationTurn: No pending user message')
    }
    return false
  }

  // Get the latest assistant message from XState context
  const snapshot = actor.getSnapshot()
  const assistantMessages = snapshot.context.messages.filter(
    (m: ChatMessage) => m.role === 'assistant'
  )
  const lastAssistantMessage = assistantMessages[assistantMessages.length - 1]

  if (!lastAssistantMessage) {
    if (process.env.NODE_ENV !== 'production') {
      logger.warn('[StreamingSession] saveConversationTurn: No assistant message found')
    }
    return false
  }

  // Read activityStream from the correct source:
  // - Final save (default): from message.activityStream (set by finalizeMessage)
  // - Intermediate/cancel save: from context.activityStream (finalizeMessage hasn't run)
  let rawActivityStream: unknown
  if (options?.readActivityStreamFromContext) {
    rawActivityStream = snapshot.context.activityStream
  } else {
    rawActivityStream = lastAssistantMessage.activityStream
  }
  const truncatedActivityStream = rawActivityStream && Array.isArray(rawActivityStream)
    ? truncateActivityStream(rawActivityStream as unknown[])
    : undefined

  const MAX_RETRIES = 3
  const BASE_DELAY_MS = 200

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      await saveConversationTurn({
        conversationId,
        userMessage: {
          id: pendingUserMessage.id,
          role: 'user',
          content: pendingUserMessage.content,
          createdAt: formatTimestamp(pendingUserMessage.timestamp),
          // Phase 9: Persist content blocks for multimodal message display
          contentBlocks: pendingUserMessage.contentBlocks
            ? JSON.stringify(pendingUserMessage.contentBlocks)
            : undefined,
        },
        assistantMessage: {
          id: lastAssistantMessage.id,
          role: 'assistant',
          content: lastAssistantMessage.content,
          createdAt: formatTimestamp(lastAssistantMessage.timestamp),
          // Include tool data if present
          toolCalls: lastAssistantMessage.toolUses
            ? JSON.stringify(
                lastAssistantMessage.toolUses.map((tu: { id: string; name: string; input?: unknown }) => ({
                  id: tu.id,
                  name: tu.name,
                  input: tu.input,
                }))
              )
            : undefined,
          toolResults: lastAssistantMessage.toolUses
            ? JSON.stringify(
                lastAssistantMessage.toolUses
                  .filter((tu: { result?: unknown }) => tu.result !== undefined)
                  .map((tu: { id: string; result?: unknown; isError?: boolean }) => ({
                    toolId: tu.id,
                    result: tu.result,
                    isError: tu.isError,
                  }))
              )
            : undefined,
          // Phase 3: Serialize activityStream as JSON string
          activityStream: truncatedActivityStream !== undefined
            ? JSON.stringify(truncatedActivityStream)
            : undefined,
          // Phase 3: Token fields
          inputTokens: tokenUsage?.inputTokens,
          outputTokens: tokenUsage?.outputTokens,
          cacheCreationTokens: tokenUsage?.cacheCreationTokens,
          cacheReadTokens: tokenUsage?.cacheReadTokens,
          // Migration 0014: Completion stats
          costUsd: tokenUsage?.costUsd,
          durationMs: tokenUsage?.durationMs,
          // For intermediate saves, tokenUsage is undefined — use null (not 'end_turn')
          // so partial saves don't look like completed responses if the app crashes.
          stopReason: tokenUsage ? (tokenUsage.stopReason ?? 'end_turn') : undefined,
        },
        // Phase 3: Turn totals
        turnCostUsd: tokenUsage?.costUsd,
        turnInputTokens: tokenUsage?.inputTokens,
        turnOutputTokens: tokenUsage?.outputTokens,
      })

      logger.debug(`[StreamingSession] Saved conversation turn for ${conversationId}`)
      return true
    } catch (err) {
      // UNIQUE constraint means the row already exists (cancel+complete race).
      // With INSERT OR REPLACE in Rust this shouldn't happen anymore,
      // but as defense-in-depth, treat it as success rather than retrying.
      const errMsg = err instanceof Error ? err.message : String(err)
      if (errMsg.includes('UNIQUE constraint')) {
        logger.debug(
          `[StreamingSession] Save skipped (row already exists): ${errMsg}`
        )
        return true
      }

      const isLastAttempt = attempt === MAX_RETRIES
      if (isLastAttempt) {
        logger.error(
          `[StreamingSession] Failed to save conversation turn after ${MAX_RETRIES} attempts:`,
          err
        )
        return false
      }
      logger.warn(
        `[StreamingSession] Save attempt ${attempt}/${MAX_RETRIES} failed, retrying in ${BASE_DELAY_MS * attempt}ms:`,
        err
      )
      await new Promise(resolve => setTimeout(resolve, BASE_DELAY_MS * attempt))
    }
  }
  return false // unreachable but satisfies TypeScript
}
