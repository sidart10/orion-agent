/**
 * Message Actions
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Actions that deal with chat messages (add, load, finalize, etc.)
 */

import { typedAssign as assign } from '../typed-assign'
import type { ChatMessage } from '../types'
import type { TextItem, SubagentItem } from '@/components/chat/activity-types'
import type { SubAgentInfo } from '@/components/chat/activity-types'
import { normalizeRestoredItems } from './activity-stream'
import { appendWithSpacing } from '../helpers'

// =============================================================================
// Helpers
// =============================================================================

/**
 * Reconstruct SubAgentInfo[] from SubagentItem entries in an activityStream.
 *
 * During live streaming, subAgents are populated via SUBAGENT_START/COMPLETE events.
 * After cold restore, the activityStream is the only source of truth since
 * context.subAgents is never persisted. This function bridges the gap.
 *
 * SubagentItem.id uses the format `subagent_${toolId}` — we strip the prefix
 * to recover the original toolId that SubAgentInfo expects.
 */
function reconstructSubAgentsFromStream(
  stream: ChatMessage['activityStream'],
): SubAgentInfo[] {
  if (!stream || stream.length === 0) return []

  return stream
    .filter((item): item is SubagentItem => item.type === 'subagent')
    .map((item) => ({
      id: item.id.startsWith('subagent_') ? item.id.slice('subagent_'.length) : item.id,
      agentType: item.agentType,
      description: item.description,
      status: item.status,
      isError: item.isError,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
      durationMs: item.durationMs,
    }))
}

// =============================================================================
// Message Actions
// =============================================================================

export const addUserMessage = assign({
  messages: ({ context, event }) => {
    if (event.type !== 'SEND') return context.messages
    const now = Date.now()
    const newMessage: ChatMessage = {
      id: `user_${now}`,
      role: 'user',
      content: event.prompt,
      timestamp: now,
      contentBlocks: event.contentBlocks,
    }
    return [...context.messages, newMessage]
  },
  // Store user message for atomic save (Story 3.8)
  // Note: XState assign runs all property functions against the SAME pre-mutation
  // context snapshot, so we can't reference the message added by `messages` above.
  // Each property gets its own `now` — sub-millisecond difference is acceptable.
  pendingUserMessage: ({ event }) => {
    if (event.type !== 'SEND') return null
    const now = Date.now()
    return {
      id: `user_${now}`,
      role: 'user' as const,
      content: event.prompt,
      timestamp: now,
      contentBlocks: event.contentBlocks,
    }
  },
  // Reset tool uses for new message
  toolUses: () => [],
  // Clear activity stream for new message (Epic: Compact Activity Stream)
  activityStream: () => [],
  // Clear any completed question when starting new message
  activeQuestion: () => null,
  retryAssistantMessageId: () => null,
})

/**
 * Manual RETRY of a failed turn: discard the failed attempt so the re-sent
 * turn starts as clean as a fresh SEND, minus the user bubble (the original
 * user message — and its id — is kept; StreamingSession re-sends it).
 *
 * - Drops the assistant message(s) after the last user message (the partial
 *   answer, with its errored tools). Mirrors the sidecar, where
 *   rollbackLastFailedTurn removes the failed turn from the Pi session.
 * - Remembers the dropped message's id in retryAssistantMessageId so the new
 *   assistant message reuses it: an intermediate save may already have
 *   persisted the partial answer under that id, and the retried turn's save
 *   (INSERT OR REPLACE by id) then overwrites that row.
 * - Resets per-turn state exactly like addUserMessage (toolUses,
 *   activityStream, activeQuestion) plus the partial text/thinking buffers.
 */
export const discardFailedTurn = assign({
  messages: ({ context }) => {
    const lastUserIdx = context.messages.map((m) => m.role).lastIndexOf('user')
    if (lastUserIdx < 0) return context.messages
    return context.messages.filter((m, i) => !(i > lastUserIdx && m.role === 'assistant'))
  },
  retryAssistantMessageId: ({ context }) => {
    const lastUserIdx = context.messages.map((m) => m.role).lastIndexOf('user')
    if (lastUserIdx < 0) return context.retryAssistantMessageId
    const failed = context.messages
      .slice(lastUserIdx + 1)
      .filter((m) => m.role === 'assistant')
      .pop()
    // A retry that failed again before STREAM_START has nothing left to drop:
    // keep the id remembered by the first retry.
    return failed?.id ?? context.retryAssistantMessageId
  },
  toolUses: () => [],
  activityStream: () => [],
  activeQuestion: () => null,
  currentMessage: () => '',
  currentThinking: () => '',
})

/**
 * Load messages with cleanup of transient state (Task 01 Fix)
 *
 * Clears all transient state to prevent cross-session contamination:
 * - toolUses: Active tool tracking from previous session
 * - currentMessage: Partial message content
 * - currentThinking: Thinking content
 * - requestId: Request tracking
 * - error: Previous error state
 * - retryAttempt: Retry counter
 * - pendingPermissions: Permission requests from previous session
 * - permissionHistory: Permission history from previous session
 *
 * Preserves session-level state:
 * - conversationId: Current conversation identifier
 * - sdkSessionId: SDK session for resumption
 * - session: Cost/token tracking info
 */
export const loadMessagesWithCleanup = assign({
  // Replace messages with loaded messages
  messages: ({ event }) => {
    if (event.type !== 'LOAD_MESSAGES') return []
    return event.messages
  },
  // Clear all transient state
  toolUses: () => [],
  currentMessage: () => '',
  currentThinking: () => '',
  requestId: () => null,
  error: () => null,
  retryAttempt: () => 0,
  pendingUserMessage: () => null,
  retryAssistantMessageId: () => null,
  pendingPermissions: () => new Map(),
  permissionHistory: () => [],
  // TIGER-2 FIX: Restore activity stream from last assistant message
  // This enables inline timeline display when switching sessions
  activityStream: ({ event }) => {
    if (event.type !== 'LOAD_MESSAGES') return []
    // Find last assistant message with activityStream
    for (let i = event.messages.length - 1; i >= 0; i--) {
      const msg = event.messages[i]
      if (msg.role === 'assistant' && msg.activityStream && msg.activityStream.length > 0) {
        // Normalize: loaded messages should never have streaming thinking items
        // or stale running/pending tools from a previous crash/restart
        return normalizeRestoredItems(msg.activityStream)
      }
    }
    return []
  },
  // Reconstruct subAgents from the last assistant message's activityStream
  // This enables subagent display after cold restore (context.subAgents is never persisted)
  subAgents: ({ event }) => {
    if (event.type !== 'LOAD_MESSAGES') return []
    // Walk backwards to find last assistant message with activityStream (matches activityStream restore)
    for (let i = event.messages.length - 1; i >= 0; i--) {
      const msg = event.messages[i]
      if (msg.role === 'assistant' && msg.activityStream && msg.activityStream.length > 0) {
        return reconstructSubAgentsFromStream(msg.activityStream)
      }
    }
    return []
  },
  // Clear message queue on session switch
  pendingMessages: () => [],
  // Clear CCW workflow progress (T4: stale workflow from previous conversation)
  lastCcwEvent: () => undefined,
  // Note: conversationId, sdkSessionId, and session are NOT cleared
  // They are preserved for session continuity
})

export const startAssistantMessage = assign({
  messages: ({ context, event }) => {
    if (event.type !== 'STREAM_START') return context.messages
    const newMessage: ChatMessage = {
      // A retried turn takes over the failed attempt's id (see discardFailedTurn).
      id: context.retryAssistantMessageId ?? event.messageId,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      isStreaming: true,
      // Initialize arrays for tool uses and thinking (Bug 2 & 3 fixes)
      toolUses: [],
      isThinking: false,
      thinkingContent: '',
    }
    return [...context.messages, newMessage]
  },
  currentMessage: () => '',
  currentThinking: () => '',
  retryAssistantMessageId: () => null,
})

export const appendChunk = assign({
  currentMessage: ({ context, event }) => {
    if (event.type !== 'CHUNK') return context.currentMessage
    return appendWithSpacing(context.currentMessage, event.text)
  },
  messages: ({ context, event }) => {
    if (event.type !== 'CHUNK') return context.messages
    const messages = [...context.messages]
    const lastMessage = messages[messages.length - 1]
    if (lastMessage && lastMessage.role === 'assistant') {
      messages[messages.length - 1] = {
        ...lastMessage,
        content: appendWithSpacing(lastMessage.content, event.text),
        // Clear thinking state when content arrives (Bug 3 fix)
        isThinking: false,
      }
    }
    return messages
  },
  // Push text to activity stream (Phase 1: Inline Activity Stream)
  activityStream: ({ context, event }) => {
    if (event.type !== 'CHUNK') return context.activityStream

    const stream = [...context.activityStream]
    const last = stream[stream.length - 1]

    // Merge consecutive text chunks (optimization)
    if (last?.type === 'text' && (last as TextItem).isPartial) {
      stream[stream.length - 1] = {
        ...last,
        content: appendWithSpacing((last as TextItem).content, event.text),
      }
    } else {
      stream.push({
        type: 'text',
        id: `text_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        content: event.text,
        timestamp: Date.now(),
        isPartial: true,
      } as TextItem)
    }
    return stream
  },
})

export const appendThinking = assign({
  currentThinking: ({ context, event }) => {
    if (event.type !== 'THINKING') return context.currentThinking
    return context.currentThinking + event.text
  },
  // Also update current assistant message for rendering (Bug 3 fix)
  messages: ({ context, event }) => {
    if (event.type !== 'THINKING') return context.messages
    const messages = [...context.messages]
    const lastMessage = messages[messages.length - 1]
    if (lastMessage && lastMessage.role === 'assistant') {
      const newThinkingContent = (lastMessage.thinkingContent || '') + event.text
      messages[messages.length - 1] = {
        ...lastMessage,
        isThinking: true,
        thinkingContent: newThinkingContent,
      }
    }
    return messages
  },
})

export const finalizeMessage = assign({
  messages: ({ context }) => {
    const messages = [...context.messages]
    const lastMessage = messages[messages.length - 1]
    if (lastMessage && lastMessage.role === 'assistant') {
      messages[messages.length - 1] = {
        ...lastMessage,
        isStreaming: false,
        // Ensure thinking state is cleared (Bug 3 fix)
        isThinking: false,
        // Keep thinkingContent for history, just hide the indicator
        // Snapshot activity stream into message for persistence.
        // Without this, dequeueMessage clears context.activityStream before
        // the message can be rendered with its historical activity timeline.
        activityStream: context.activityStream.length > 0
          ? [...context.activityStream]
          : lastMessage.activityStream, // Preserve if already set (e.g., restored from DB)
      }
    }
    return messages
  },
  currentMessage: () => '',
  currentThinking: () => '',
  requestId: () => null,
})

export const clearPendingUserMessage = assign({
  pendingUserMessage: () => null,
})
